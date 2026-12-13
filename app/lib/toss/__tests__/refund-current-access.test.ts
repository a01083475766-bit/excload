import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma } = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    payment: { findMany: vi.fn() },
    paymentCancellation: { groupBy: vi.fn() },
    subscription: { findMany: vi.fn() },
    pointHistory: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    entitlement: { findMany: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('@/app/lib/prisma', () => ({ prisma }));

import {
  paymentControlsCurrentAccess,
  settleRefundAccess,
} from '@/app/lib/toss/refund-settlement';

const paidAt = new Date('2026-12-13T15:12:02.943Z');
const nextBilling = new Date('2027-01-13T15:11:56.474Z');
const now = new Date('2026-12-14T01:09:00Z');

const payment = {
  id: 'pay-toss',
  userId: 'user-1',
  plan: 'PRO',
  createdAt: paidAt,
  paymentProvider: 'TOSS',
  stripeSubscriptionId: null,
};

function staleStripeRows() {
  return Array.from({ length: 8 }, (_, index) => ({
    status: 'active',
    stripeSubscriptionId: `sub_old_${index}`,
    currentPeriodEnd: null,
    paymentProvider: null,
  }));
}

describe('refund current access', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue({ plan: 'PRO', points: 0, nextBillingDate: nextBilling });
    prisma.payment.findMany.mockResolvedValue([]);
    prisma.paymentCancellation.groupBy.mockResolvedValue([]);
    prisma.subscription.findMany.mockResolvedValue([]);
    prisma.pointHistory.findFirst.mockResolvedValue(null);
    prisma.pointHistory.findMany.mockResolvedValue([
      { change: 95050, reason: 'TOSS_PAYMENT_RESET', createdAt: paidAt },
      { change: -100000, reason: 'REFUND_REQUEST_HOLD', createdAt: new Date('2026-12-14T01:03:53Z') },
    ]);
    prisma.pointHistory.create.mockResolvedValue({});
    prisma.user.update.mockResolvedValue({});
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    prisma.entitlement.findMany.mockResolvedValue([]);
    prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));
  });

  it('treats the Toss payment as current even when eight empty Stripe rows remain', async () => {
    prisma.subscription.findMany.mockResolvedValue(staleStripeRows());
    await expect(paymentControlsCurrentAccess(payment, now)).resolves.toBe(true);
  });

  it('keeps the current subscription when an older payment is refunded', async () => {
    prisma.payment.findMany.mockResolvedValue([{ id: 'pay-newer', amount: 4000 }]);
    await expect(paymentControlsCurrentAccess({
      ...payment,
      id: 'pay-old',
      createdAt: new Date('2026-04-14T00:00:00Z'),
    }, now)).resolves.toBe(false);
  });

  it('keeps the current subscription when a later payment was fully cancelled', async () => {
    prisma.payment.findMany.mockResolvedValue([{ id: 'pay-cancelled', amount: 4000 }]);
    prisma.paymentCancellation.groupBy.mockResolvedValue([
      { paymentId: 'pay-cancelled', _sum: { cancelAmount: 4000 } },
    ]);
    await expect(paymentControlsCurrentAccess(payment, now)).resolves.toBe(true);
  });

  it('does not end a separate Stripe subscription that still has a paid period', async () => {
    prisma.subscription.findMany.mockResolvedValue([{
      status: 'active',
      stripeSubscriptionId: 'sub_live',
      currentPeriodEnd: new Date('2027-06-01T00:00:00Z'),
      paymentProvider: 'STRIPE',
    }]);
    await expect(paymentControlsCurrentAccess(payment, now)).resolves.toBe(false);
  });

  it('does not treat a billing-free admin grant as a payment period', async () => {
    prisma.user.findUnique.mockResolvedValue({ plan: 'PRO', points: 100000, nextBillingDate: null });
    await expect(paymentControlsCurrentAccess(payment, now)).resolves.toBe(false);
  });

  it('ends the Toss subscription without restoring the held paid balance', async () => {
    prisma.subscription.findMany.mockResolvedValue(staleStripeRows());
    prisma.user.findUnique.mockResolvedValue({ plan: 'PRO', points: 0, nextBillingDate: nextBilling });
    const outcome = await settleRefundAccess({
      payment,
      refundRequestId: 'refund-1',
      settlement: 'end',
    });
    expect(outcome.changedCurrentAccess).toBe(true);
    expect(prisma.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        plan: 'FREE',
        subscriptionStatus: 'canceled',
        cancelAtPeriodEnd: false,
        nextBillingDate: null,
        pendingPlan: null,
        pendingPlanApplyAt: null,
      }),
    }));
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(JSON.stringify(prisma.user.updateMany.mock.calls)).not.toContain('tossBillingKey');
    expect(prisma.pointHistory.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ reason: 'PAID_ACCESS_ENDED_FREE_USAGE', change: 5000 }),
    }));
  });

  it('does not grant the held balance again when the end settlement is repeated', async () => {
    prisma.user.findUnique.mockResolvedValue({ plan: 'FREE', points: 5000, nextBillingDate: null });
    prisma.pointHistory.findFirst
      .mockResolvedValueOnce({ createdAt: new Date('2026-12-14T01:03:53Z') })
      .mockResolvedValueOnce({ id: 'ended' });
    const outcome = await settleRefundAccess({
      payment,
      refundRequestId: 'refund-1',
      settlement: 'end',
    });
    expect(outcome.changedCurrentAccess).toBe(false);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.pointHistory.create).not.toHaveBeenCalled();
  });
});
