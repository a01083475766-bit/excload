import { prisma } from '@/app/lib/prisma';
import {
  isLiveStripeSubscription,
  liveStripeSubscriptionWhere,
} from '@/app/lib/subscription/current-stripe-subscription';
import { applyFreeMemberUsage } from '@/app/lib/subscription/free-usage-policy';
import { isPaidDbPlan } from '@/app/lib/subscription/plan-change';

type CancelPeriodUser = {
  plan: string;
  cancelAtPeriodEnd: boolean;
  nextBillingDate: Date | null;
};

/** 해지 예약이 있고 다음 결제일이 지난 유료 회원. 결제일 없는 관리자·이용권 부여는 해당하지 않는다. */
export function isCancelPeriodExpired(user: CancelPeriodUser, now = new Date()): boolean {
  if (!isPaidDbPlan(user.plan)) return false;
  if (!user.cancelAtPeriodEnd || !user.nextBillingDate) return false;
  return user.nextBillingDate.getTime() <= now.getTime();
}

export function paidPeriodRemains(user: CancelPeriodUser, now = new Date()): boolean {
  if (!isPaidDbPlan(user.plan)) return false;
  if (!user.nextBillingDate) return true;
  return user.nextBillingDate.getTime() > now.getTime();
}

async function hasActiveStripeSubscription(userId: string, now: Date): Promise<boolean> {
  const row = await prisma.subscription.findFirst({
    where: liveStripeSubscriptionWhere(userId, now),
    select: {
      status: true,
      stripeSubscriptionId: true,
      currentPeriodEnd: true,
      paymentProvider: true,
    },
  });
  return isLiveStripeSubscription(row, now);
}

/**
 * 해지 예약의 이용 기간이 끝나면 FREE로 한 번만 바꾼다.
 * 유료 사용량은 무료 회원 기준으로 맞추고, 관리자 지급과 구매분은 남긴다.
 * 기간이 남은 Stripe 구독이 있으면 Stripe 이벤트가 그 기간을 관리한다.
 */
export async function expireCancelledPaidPeriod(
  userId: string,
  now = new Date(),
): Promise<'expired' | 'skipped_stripe' | 'unchanged'> {
  if (await hasActiveStripeSubscription(userId, now)) return 'skipped_stripe';
  const updated = await prisma.user.updateMany({
    where: {
      id: userId,
      plan: { in: ['PRO', 'YEARLY'] },
      cancelAtPeriodEnd: true,
      nextBillingDate: { lte: now },
    },
    data: {
      plan: 'FREE',
      subscriptionStatus: 'canceled',
      cancelAtPeriodEnd: false,
      nextBillingDate: null,
      pendingPlan: null,
      pendingPlanApplyAt: null,
    },
  });
  if (updated.count === 0) return 'unchanged';
  await applyFreeMemberUsage(userId, now);
  return 'expired';
}

export async function expireDueCancelledSubscriptions(now = new Date()): Promise<number> {
  const due = await prisma.user.findMany({
    where: {
      plan: { in: ['PRO', 'YEARLY'] },
      cancelAtPeriodEnd: true,
      nextBillingDate: { lte: now },
    },
    select: { id: true },
    take: 50,
  });
  let expired = 0;
  for (const row of due) {
    if ((await expireCancelledPaidPeriod(row.id, now)) === 'expired') expired += 1;
  }
  return expired;
}
