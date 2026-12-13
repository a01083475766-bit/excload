import { prisma } from '@/app/lib/prisma';
import {
  isLiveStripeSubscription,
  liveStripeSubscriptionWhere,
  paymentOwnsBillingPeriod,
  stripePeriodMatchesBillingDate,
} from '@/app/lib/subscription/current-stripe-subscription';
import { applyFreeMemberUsage, PAID_ACCESS_ENDED_FREE_USAGE } from '@/app/lib/subscription/free-usage-policy';
import { resolveVoucherEntitlementsForUser } from '@/app/lib/voucher/resolve-entitlements';

export const OPEN_REFUND_STATUSES = ['REQUESTED', 'APPROVED', 'PROCESSING', 'NEEDS_REVIEW'] as const;

export type RefundSettlement = 'continue_stop' | 'continue_keep' | 'end';

type AccessPayment = {
  id: string;
  userId: string;
  plan: string;
  createdAt: Date;
  paymentProvider?: string | null;
  stripeSubscriptionId?: string | null;
};

/**
 * 이 결제가 지금 유료 이용 기간을 만든 결제인지 판단한다.
 * 기간이 없는 과거 Stripe 행은 현재 구독으로 보지 않는다.
 * 기간이 남은 Stripe 구독, 청구일이 없는 관리자 부여는 이 결제로 종료하지 않는다.
 */
export async function paymentControlsCurrentAccess(payment: AccessPayment, now = new Date()): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: payment.userId },
    select: { plan: true, nextBillingDate: true },
  });
  if (!user || (user.plan !== 'PRO' && user.plan !== 'YEARLY')) return false;
  if (user.plan !== payment.plan) return false;
  const nextBillingDate = user.nextBillingDate;
  if (!nextBillingDate || nextBillingDate.getTime() <= now.getTime()) return false;
  if (!paymentOwnsBillingPeriod({ plan: payment.plan, paidAt: payment.createdAt, nextBillingDate })) {
    return false;
  }
  const newer = await prisma.payment.findMany({
    where: {
      userId: payment.userId,
      amount: { gt: 0 },
      createdAt: { gt: payment.createdAt },
      id: { not: payment.id },
    },
    select: { id: true, amount: true },
  });
  if (await hasOpenSuccessorPayment(newer)) return false;

  const rows = await prisma.subscription.findMany({
    where: liveStripeSubscriptionWhere(payment.userId, now),
    select: {
      status: true,
      stripeSubscriptionId: true,
      currentPeriodEnd: true,
      paymentProvider: true,
    },
  });
  const live = rows.filter((row) => isLiveStripeSubscription(row, now));
  if (live.length === 0) return true;
  const ownsDisplayedPeriod = live.some((row) =>
    stripePeriodMatchesBillingDate(row.currentPeriodEnd, nextBillingDate),
  );
  if (!ownsDisplayedPeriod) return false;
  return live.some((row) => row.stripeSubscriptionId === payment.stripeSubscriptionId);
}

async function hasOpenSuccessorPayment(payments: Array<{ id: string; amount: number }>): Promise<boolean> {
  if (payments.length === 0) return false;
  const cancelled = await prisma.paymentCancellation.groupBy({
    by: ['paymentId'],
    where: { paymentId: { in: payments.map((row) => row.id) }, status: 'SUCCEEDED' },
    _sum: { cancelAmount: true },
  });
  const cancelledByPayment = new Map(cancelled.map((row) => [row.paymentId, row._sum.cancelAmount ?? 0]));
  return payments.some((row) => (cancelledByPayment.get(row.id) ?? 0) < row.amount);
}

export async function restoreHeldUsageOnce(userId: string, refundRequestId: string): Promise<number> {
  const restoreReason = `REFUND_REQUEST_RESTORE:${refundRequestId}`;
  return prisma.$transaction(async (tx) => {
    const already = await tx.pointHistory.findFirst({
      where: { userId, reason: restoreReason },
      select: { id: true },
    });
    if (already) return 0;
    const hold = await tx.pointHistory.findFirst({
      where: { userId, reason: 'REFUND_REQUEST_HOLD', change: { lt: 0 } },
      orderBy: { createdAt: 'desc' },
      select: { change: true },
    });
    const amount = hold ? Math.abs(hold.change) : 0;
    if (amount <= 0) return 0;
    await tx.user.update({
      where: { id: userId },
      data: { points: { increment: amount } },
    });
    await tx.pointHistory.create({
      data: { userId, change: amount, reason: restoreReason },
    });
    return amount;
  });
}

async function paidAccessAlreadyEnded(userId: string): Promise<boolean> {
  const hold = await prisma.pointHistory.findFirst({
    where: { userId, reason: 'REFUND_REQUEST_HOLD', change: { lt: 0 } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  if (!hold) return false;
  const ended = await prisma.pointHistory.findFirst({
    where: {
      userId,
      reason: PAID_ACCESS_ENDED_FREE_USAGE,
      createdAt: { gte: hold.createdAt },
    },
    select: { id: true },
  });
  return Boolean(ended);
}

/**
 * 이 결제가 현재 유료 구독을 만든 경우에만 플랜을 바꾼다.
 * 과거 결제 환불이 이후의 정상 구독을 종료하지 않는다.
 */
export async function settleRefundAccess(input: {
  payment: AccessPayment;
  refundRequestId: string;
  settlement: RefundSettlement;
}): Promise<{ changedCurrentAccess: boolean }> {
  const controls = await paymentControlsCurrentAccess(input.payment);
  if (input.settlement === 'end') {
    if (!controls) {
      const subscriber = await prisma.user.findUnique({
        where: { id: input.payment.userId },
        select: { plan: true, nextBillingDate: true },
      });
      const alreadyEnded = subscriber?.plan === 'FREE' && !subscriber.nextBillingDate;
      if (alreadyEnded || (await paidAccessAlreadyEnded(input.payment.userId))) {
        await applyFreeMemberUsage(input.payment.userId);
        return { changedCurrentAccess: false };
      }
      await restoreHeldUsageOnce(input.payment.userId, input.refundRequestId);
      return { changedCurrentAccess: false };
    }
    const endedAt = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.user.updateMany({
        where: { id: input.payment.userId, plan: { in: ['PRO', 'YEARLY'] } },
        data: {
          plan: 'FREE',
          subscriptionStatus: 'canceled',
          cancelAtPeriodEnd: false,
          nextBillingDate: null,
          pendingPlan: null,
          pendingPlanApplyAt: null,
        },
      });
      await applyFreeMemberUsage(input.payment.userId, endedAt, tx);
      await resolveVoucherEntitlementsForUser(tx, input.payment.userId, endedAt);
    });
    return { changedCurrentAccess: true };
  }

  await restoreHeldUsageOnce(input.payment.userId, input.refundRequestId);
  if (!controls) return { changedCurrentAccess: false };
  const subscriber = await prisma.user.findUnique({
    where: { id: input.payment.userId },
    select: { cancelAtPeriodEnd: true },
  });
  const keepCustomerCancellation = input.settlement === 'continue_keep' && subscriber?.cancelAtPeriodEnd === true;
  await prisma.user.updateMany({
    where: { id: input.payment.userId, plan: { in: ['PRO', 'YEARLY'] } },
    data: { cancelAtPeriodEnd: keepCustomerCancellation || input.settlement === 'continue_stop' },
  });
  return { changedCurrentAccess: true };
}
