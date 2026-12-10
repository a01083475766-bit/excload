import { prisma } from '@/app/lib/prisma';
import { applyFreeMemberUsage } from '@/app/lib/subscription/free-usage-policy';

export const OPEN_REFUND_STATUSES = ['REQUESTED', 'APPROVED', 'PROCESSING', 'NEEDS_REVIEW'] as const;

export type RefundSettlement = 'continue_stop' | 'continue_keep' | 'end';

type AccessPayment = {
  id: string;
  userId: string;
  plan: string;
  createdAt: Date;
};

export async function paymentControlsCurrentAccess(payment: AccessPayment, now = new Date()): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: payment.userId },
    select: { plan: true, nextBillingDate: true },
  });
  if (!user || (user.plan !== 'PRO' && user.plan !== 'YEARLY')) return false;
  if (user.plan !== payment.plan) return false;
  if (!user.nextBillingDate || user.nextBillingDate.getTime() <= now.getTime()) return false;
  const stripe = await prisma.subscription.findFirst({
    where: {
      userId: payment.userId,
      status: { in: ['active', 'trialing', 'past_due'] },
      stripeSubscriptionId: { not: '' },
    },
    select: { id: true },
  });
  if (stripe) return false;
  const newer = await prisma.payment.findFirst({
    where: {
      userId: payment.userId,
      amount: { gt: 0 },
      createdAt: { gt: payment.createdAt },
      id: { not: payment.id },
    },
    select: { id: true },
  });
  return !newer;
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
      await restoreHeldUsageOnce(input.payment.userId, input.refundRequestId);
      return { changedCurrentAccess: false };
    }
    await prisma.user.updateMany({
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
    await applyFreeMemberUsage(input.payment.userId);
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
