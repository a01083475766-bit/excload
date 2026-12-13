import { addBillingPeriod, isPaidDbPlan, type PaidDbPlan } from '@/app/lib/subscription/plan-change';

const LIVE_STRIPE_STATUSES = new Set(['active', 'trialing', 'past_due']);

/** 결제 시각과 다음 청구일이 같은 주기로 계산됐는지 볼 때 허용하는 차이. */
export const BILLING_PERIOD_MATCH_SLACK_MS = 3 * 24 * 60 * 60 * 1000;

export type StripeSubscriptionPeriod = {
  status?: string | null;
  stripeSubscriptionId?: string | null;
  currentPeriodEnd?: Date | null;
  paymentProvider?: string | null;
};

/**
 * 기간 종료일이 남아 있는 Stripe 구독만 현재 구독으로 본다.
 * 상태만 활성이고 기간이 비어 있는 과거 행은 현재 구독이 아니다.
 */
export function isLiveStripeSubscription(
  row: StripeSubscriptionPeriod | null | undefined,
  now = new Date(),
): boolean {
  if (!row?.stripeSubscriptionId) return false;
  if (row.paymentProvider === 'TOSS') return false;
  if (!row.status || !LIVE_STRIPE_STATUSES.has(row.status)) return false;
  if (!row.currentPeriodEnd) return false;
  return row.currentPeriodEnd.getTime() > now.getTime();
}

export function liveStripeSubscriptionWhere(userId: string, now = new Date()) {
  return {
    userId,
    status: { in: ['active', 'trialing', 'past_due'] as string[] },
    stripeSubscriptionId: { not: '' },
    currentPeriodEnd: { gt: now },
    NOT: { paymentProvider: 'TOSS' },
  };
}

export function paymentOwnsBillingPeriod(input: {
  plan: string;
  paidAt: Date;
  nextBillingDate: Date;
}): boolean {
  if (!isPaidDbPlan(input.plan)) return false;
  if (input.nextBillingDate.getTime() <= input.paidAt.getTime()) return false;
  const expected = addBillingPeriod(input.paidAt, input.plan as PaidDbPlan);
  return Math.abs(input.nextBillingDate.getTime() - expected.getTime()) <= BILLING_PERIOD_MATCH_SLACK_MS;
}

export function stripePeriodMatchesBillingDate(
  periodEnd: Date | null | undefined,
  nextBillingDate: Date,
): boolean {
  if (!periodEnd) return false;
  return Math.abs(periodEnd.getTime() - nextBillingDate.getTime()) <= BILLING_PERIOD_MATCH_SLACK_MS;
}
