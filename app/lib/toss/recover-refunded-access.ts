import { prisma } from '@/app/lib/prisma';
import { applyFreeMemberUsage } from '@/app/lib/subscription/free-usage-policy';
import { paymentControlsCurrentAccess } from '@/app/lib/toss/refund-settlement';
import { resolveVoucherEntitlementsForUser } from '@/app/lib/voucher/resolve-entitlements';

export type RefundedAccessRecovery =
  | { ok: true; status: 'recovered' | 'already_recovered' | 'dry_run'; points: number }
  | { ok: false; code: 'PAYMENT_NOT_FOUND' | 'REFUND_NOT_COMPLETE' | 'NOT_CURRENT_ACCESS' };

/**
 * 토스 전액 환불은 끝났는데 유료 권한이 남은 회원을 한 번 맞춘다.
 * 결제·취소·환불 원장과 카드, 과거 Stripe 행은 바꾸지 않는다.
 * 이미 FREE이고 청구일이 없으면 포인트를 다시 만들지 않는다.
 */
export async function recoverRefundedTossAccess(input: {
  paymentId: string;
  execute?: boolean;
  now?: Date;
}): Promise<RefundedAccessRecovery> {
  const now = input.now ?? new Date();
  const payment = await prisma.payment.findUnique({
    where: { id: input.paymentId },
    select: {
      id: true,
      userId: true,
      amount: true,
      plan: true,
      createdAt: true,
      paymentProvider: true,
      stripeSubscriptionId: true,
      tossPaymentKey: true,
    },
  });
  if (!payment?.userId || payment.paymentProvider !== 'TOSS' || !payment.tossPaymentKey || payment.amount <= 0) {
    return { ok: false, code: 'PAYMENT_NOT_FOUND' };
  }
  const userId = payment.userId;
  const cancellation = await prisma.paymentCancellation.findFirst({
    where: { paymentId: payment.id, status: 'SUCCEEDED' },
    orderBy: { createdAt: 'desc' },
    select: { cancelAmount: true, balanceAmount: true },
  });
  const request = await prisma.refundRequest.findFirst({
    where: { paymentId: payment.id, status: 'COMPLETED', settlement: 'end' },
    select: { id: true },
  });
  if (
    !cancellation
    || cancellation.cancelAmount !== payment.amount
    || cancellation.balanceAmount !== 0
    || !request
  ) {
    return { ok: false, code: 'REFUND_NOT_COMPLETE' };
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      plan: true,
      points: true,
      cancelAtPeriodEnd: true,
      nextBillingDate: true,
      pendingPlan: true,
    },
  });
  if (!user) return { ok: false, code: 'PAYMENT_NOT_FOUND' };

  const already = user.plan === 'FREE' && !user.cancelAtPeriodEnd && !user.nextBillingDate && !user.pendingPlan;
  if (already) {
    if (input.execute === false) return { ok: true, status: 'already_recovered', points: user.points };
    const points = await applyFreeMemberUsage(userId, now);
    return { ok: true, status: points === user.points ? 'already_recovered' : 'recovered', points };
  }

  const controls = await paymentControlsCurrentAccess({
    id: payment.id,
    userId,
    plan: payment.plan,
    createdAt: payment.createdAt,
    paymentProvider: payment.paymentProvider,
    stripeSubscriptionId: payment.stripeSubscriptionId,
  }, now);
  if (!controls) return { ok: false, code: 'NOT_CURRENT_ACCESS' };
  if (input.execute === false) return { ok: true, status: 'dry_run', points: user.points };

  const points = await prisma.$transaction(async (tx) => {
    await tx.user.updateMany({
      where: { id: userId, plan: { in: ['PRO', 'YEARLY'] } },
      data: {
        plan: 'FREE',
        subscriptionStatus: 'canceled',
        cancelAtPeriodEnd: false,
        nextBillingDate: null,
        pendingPlan: null,
        pendingPlanApplyAt: null,
      },
    });
    const nextPoints = await applyFreeMemberUsage(userId, now, tx);
    await resolveVoucherEntitlementsForUser(tx, userId, now);
    return nextPoints;
  });
  return { ok: true, status: 'recovered', points };
}
