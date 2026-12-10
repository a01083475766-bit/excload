import { prisma } from '@/app/lib/prisma';
import { isAdminEmail } from '@/app/lib/admin-auth';
import { markFingerprintsBlockedOnWithdraw } from '@/app/lib/free-benefit-fingerprint';
import { retireTossBillingKey } from '@/app/lib/toss/retire-billing-key';
import {
  applyCommerceRetention,
  buildCommerceRetentionPlan,
  canSealCommerceIdentity,
  needsCommerceRetention,
} from '@/app/lib/commerce-retention';
import Stripe from 'stripe';

export class DeleteUserAccountError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'DeleteUserAccountError';
    this.statusCode = statusCode;
  }
}

async function cancelActiveStripeSubscriptions(userId: string): Promise<void> {
  if (!process.env.STRIPE_SECRET_KEY) return;

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
    apiVersion: '2026-02-25.clover',
  });

  const subs = await prisma.subscription.findMany({
    where: { userId },
    select: {
      stripeSubscriptionId: true,
      status: true,
    },
  });

  for (const sub of subs) {
    if (
      sub.stripeSubscriptionId &&
      ['active', 'trialing', 'past_due', 'unpaid'].includes(sub.status)
    ) {
      try {
        await stripe.subscriptions.cancel(sub.stripeSubscriptionId);
      } catch (error) {
        console.error('[deleteUserAccount] Stripe 구독 해지 실패:', error);
      }
    }
  }
}

/**
 * 계정·로그인·빌링키는 삭제하고, 결제·취소·환불·계약 기록은 법정 보존 기간 동안 분리 보관한다.
 * 관리자 삭제·유예 만료 후 cron purge 에서 사용.
 */
export async function hardDeleteUserAccountById(userId: string): Promise<{ email: string }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      phone: true,
      deviceId: true,
      plan: true,
    },
  });

  if (!user) {
    throw new DeleteUserAccountError('사용자를 찾을 수 없습니다.', 404);
  }

  if (isAdminEmail(user.email)) {
    throw new DeleteUserAccountError('관리자 계정은 삭제할 수 없습니다.', 400);
  }

  const pendingRefund = await prisma.refundRequest.findFirst({
    where: {
      userId,
      status: { in: ['REQUESTED', 'APPROVED', 'PROCESSING', 'NEEDS_REVIEW'] },
    },
    select: { id: true },
  });

  if (pendingRefund) {
    throw new DeleteUserAccountError(
      '환불 신청이 진행 중입니다. 처리 완료 후 삭제할 수 있습니다.',
      400,
    );
  }

  const [paymentCount, cancellationCount, refundCount, subscriptionCount] = await Promise.all([
    prisma.payment.count({ where: { userId } }),
    prisma.paymentCancellation.count({ where: { userId } }),
    prisma.refundRequest.count({ where: { userId } }),
    prisma.subscription.count({ where: { userId } }),
  ]);
  if (
    needsCommerceRetention({
      plan: user.plan,
      paymentCount,
      cancellationCount,
      refundCount,
      subscriptionCount,
    }) &&
    !canSealCommerceIdentity()
  ) {
    throw new DeleteUserAccountError(
      '거래기록 보존에 필요한 암호화 키가 없어 계정 삭제를 중단했습니다.',
      503,
    );
  }

  const billingUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { tossBillingKey: true },
  });
  if (billingUser?.tossBillingKey) {
    const retired = await retireTossBillingKey({
      userId,
      stored: billingUser.tossBillingKey,
      reason: 'ACCOUNT_PURGE',
    });
    if (!retired.ok) {
      throw new DeleteUserAccountError(
        '등록된 결제카드를 삭제하지 못해 계정 삭제를 중단했습니다. 잠시 후 다시 시도해 주세요.',
        502,
      );
    }
  }

  await cancelActiveStripeSubscriptions(userId);

  await markFingerprintsBlockedOnWithdraw({
    email: user.email,
    phone: user.phone,
    deviceId: user.deviceId,
  });

  await prisma.$transaction(async (tx) => {
    const [account, payments, cancellations, refunds, subscriptions, attempts] = await Promise.all([
      tx.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          name: true,
          plan: true,
          subscriptionStatus: true,
          cancelAtPeriodEnd: true,
          nextBillingDate: true,
          createdAt: true,
          deletedAt: true,
        },
      }),
      tx.payment.findMany({
        where: { userId },
        select: {
          id: true,
          createdAt: true,
          paymentProvider: true,
          tossPaymentKey: true,
          tossOrderId: true,
        },
      }),
      tx.paymentCancellation.findMany({
        where: { userId },
        select: { id: true, paymentId: true, createdAt: true, completedAt: true },
      }),
      tx.refundRequest.findMany({
        where: { userId },
        select: { id: true, paymentId: true, createdAt: true, processedAt: true },
      }),
      tx.subscription.findMany({
        where: { userId },
        select: {
          id: true,
          paymentProvider: true,
          status: true,
          cancelAtPeriodEnd: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          stripeSubscriptionId: true,
          createdAt: true,
        },
      }),
      tx.paymentAttempt.findMany({
        where: { userId },
        select: { status: true, orderId: true, tossPaymentKey: true },
      }),
    ]);
    if (!account) {
      throw new DeleteUserAccountError('사용자를 찾을 수 없습니다.', 404);
    }
    const plan = buildCommerceRetentionPlan({
      user: account,
      payments,
      cancellations,
      refunds,
      subscriptions,
      attempts,
    });
    if (!plan.ok) {
      throw new DeleteUserAccountError(
        '거래기록 보존에 필요한 암호화 키가 없어 계정 삭제를 중단했습니다.',
        503,
      );
    }
    if (plan.retain) {
      await applyCommerceRetention(tx, userId, plan);
    }

    await tx.paymentAttempt.deleteMany({ where: { userId } });
    await tx.userFavoriteMall.deleteMany({ where: { userId } });
    await tx.userFavoriteMallUrlSeen.deleteMany({ where: { userId } });
    await tx.subscription.deleteMany({ where: { userId } });
    await tx.pointHistory.deleteMany({ where: { userId } });
    await tx.emailVerificationToken.deleteMany({ where: { email: account.email } });
    await tx.signupVerification.deleteMany({ where: { email: account.email } });
    await tx.passwordResetCode.deleteMany({ where: { email: account.email } });
    await tx.user.delete({ where: { id: userId } });
  }, { timeout: 20000 });

  return { email: user.email };
}

/** @deprecated hardDeleteUserAccountById 사용. 관리자 API 호환용 별칭 */
export const deleteUserAccountById = hardDeleteUserAccountById;
