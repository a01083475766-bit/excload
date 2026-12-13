import { describe, expect, it } from 'vitest';
import {
  isLiveStripeSubscription,
  paymentOwnsBillingPeriod,
} from '@/app/lib/subscription/current-stripe-subscription';

describe('current stripe subscription', () => {
  const paidAt = new Date('2026-12-13T15:12:02.943Z');
  const nextBilling = new Date('2027-01-13T15:11:56.474Z');

  it('matches the billing period created by a Toss payment', () => {
    expect(paymentOwnsBillingPeriod({ plan: 'PRO', paidAt, nextBillingDate: nextBilling })).toBe(true);
    expect(paymentOwnsBillingPeriod({
      plan: 'PRO',
      paidAt: new Date('2026-04-14T00:00:00Z'),
      nextBillingDate: nextBilling,
    })).toBe(false);
  });

  it('ignores an active Stripe row whose period end is empty', () => {
    expect(isLiveStripeSubscription({
      status: 'active',
      stripeSubscriptionId: 'sub_old',
      currentPeriodEnd: null,
      paymentProvider: null,
    })).toBe(false);
  });

  it('keeps a Stripe subscription whose paid period is still open', () => {
    expect(isLiveStripeSubscription({
      status: 'active',
      stripeSubscriptionId: 'sub_live',
      currentPeriodEnd: new Date('2027-06-01T00:00:00Z'),
      paymentProvider: 'STRIPE',
    }, new Date('2026-12-14T00:00:00Z'))).toBe(true);
  });
});
