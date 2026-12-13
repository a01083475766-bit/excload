import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma } = vi.hoisted(() => ({
  prisma: {
    user: { updateMany: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
    subscription: { findFirst: vi.fn() },
    pointHistory: { findMany: vi.fn(), create: vi.fn() },
  },
}));

vi.mock('@/app/lib/prisma', () => ({ prisma }));

import {
  expireCancelledPaidPeriod,
  isCancelPeriodExpired,
  paidPeriodRemains,
} from '@/app/lib/subscription/paid-period-expiry';

describe('paid period expiry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.subscription.findFirst.mockResolvedValue(null);
    prisma.user.findUnique.mockResolvedValue({ points: 100000 });
    prisma.pointHistory.findMany.mockResolvedValue([
      { change: 95000, reason: 'TOSS_PAYMENT_RESET', createdAt: new Date('2026-01-01T00:00:00Z') },
    ]);
    prisma.pointHistory.create.mockResolvedValue({});
    prisma.user.updateMany.mockImplementation(async () => ({ count: 1 }));
  });

  it('keeps access until the billing date and expires only a cancelled paid period', () => {
    const future = new Date(Date.now() + 86_400_000);
    const past = new Date(Date.now() - 86_400_000);
    expect(paidPeriodRemains({ plan: 'YEARLY', cancelAtPeriodEnd: true, nextBillingDate: future })).toBe(true);
    expect(isCancelPeriodExpired({ plan: 'PRO', cancelAtPeriodEnd: true, nextBillingDate: future })).toBe(false);
    expect(isCancelPeriodExpired({ plan: 'YEARLY', cancelAtPeriodEnd: true, nextBillingDate: past })).toBe(true);
    expect(isCancelPeriodExpired({ plan: 'PRO', cancelAtPeriodEnd: false, nextBillingDate: past })).toBe(false);
    expect(isCancelPeriodExpired({ plan: 'PRO', cancelAtPeriodEnd: true, nextBillingDate: null })).toBe(false);
  });

  it('converts an expired cancellation to FREE once and leaves Stripe subscriptions alone', async () => {
    expect(await expireCancelledPaidPeriod('user-1')).toBe('expired');
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ plan: 'FREE', subscriptionStatus: 'canceled' }),
      })
    );
    prisma.user.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await expireCancelledPaidPeriod('user-1')).toBe('unchanged');

    prisma.subscription.findFirst.mockResolvedValue({
      id: 'sub-old',
      status: 'active',
      stripeSubscriptionId: 'sub_old',
      currentPeriodEnd: null,
      paymentProvider: null,
    });
    expect(await expireCancelledPaidPeriod('stale-stripe-user')).toBe('expired');

    prisma.subscription.findFirst.mockResolvedValue({
      status: 'active',
      stripeSubscriptionId: 'sub_live',
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
      paymentProvider: 'STRIPE',
    });
    expect(await expireCancelledPaidPeriod('stripe-user')).toBe('skipped_stripe');
  });
});
