import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma } = vi.hoisted(() => ({
  prisma: {
    payment: { findUnique: vi.fn(), findMany: vi.fn() },
    paymentCancellation: { findFirst: vi.fn(), groupBy: vi.fn() },
    refundRequest: { findFirst: vi.fn() },
    user: { findUnique: vi.fn(), updateMany: vi.fn() },
    subscription: { findMany: vi.fn() },
    pointHistory: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    entitlement: { findMany: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('@/app/lib/prisma', () => ({
  prisma: {
    payment: prisma.payment,
    paymentCancellation: prisma.paymentCancellation,
    refundRequest: prisma.refundRequest,
    user: prisma.user,
    subscription: prisma.subscription,
    pointHistory: prisma.pointHistory,
    entitlement: prisma.entitlement,
    $transaction: prisma.$transaction,
  },
}));

import { recoverRefundedTossAccess } from '@/app/lib/toss/recover-refunded-access';

const paidAt = new Date('2026-12-13T15:12:02.943Z');

describe('recover refunded toss access', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-toss',
      userId: 'user-1',
      amount: 4000,
      plan: 'PRO',
      createdAt: paidAt,
      paymentProvider: 'TOSS',
      stripeSubscriptionId: null,
      tossPaymentKey: 'pay_key',
    });
    prisma.payment.findMany.mockResolvedValue([]);
    prisma.paymentCancellation.groupBy.mockResolvedValue([]);
    prisma.paymentCancellation.findFirst.mockResolvedValue({ cancelAmount: 4000, balanceAmount: 0 });
    prisma.refundRequest.findFirst.mockResolvedValue({ id: 'refund-1' });
    prisma.user.findUnique.mockResolvedValue({
      plan: 'PRO',
      points: 100000,
      cancelAtPeriodEnd: true,
      nextBillingDate: new Date('2027-01-13T15:11:56.474Z'),
      pendingPlan: null,
    });
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    prisma.subscription.findMany.mockResolvedValue(
      Array.from({ length: 8 }, () => ({
        status: 'active',
        stripeSubscriptionId: 'sub_old',
        currentPeriodEnd: null,
        paymentProvider: null,
      })),
    );
    prisma.pointHistory.findMany.mockResolvedValue([
      { change: 95050, reason: 'TOSS_PAYMENT_RESET', createdAt: paidAt },
      { change: -100000, reason: 'REFUND_REQUEST_HOLD', createdAt: new Date('2026-12-14T01:03:53Z') },
      { change: 100000, reason: 'REFUND_REQUEST_RESTORE:refund-1', createdAt: new Date('2026-12-14T01:09:03Z') },
    ]);
    prisma.pointHistory.findFirst.mockResolvedValue(null);
    prisma.pointHistory.create.mockResolvedValue({});
    prisma.entitlement.findMany.mockResolvedValue([]);
    prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));
  });

  it('turns the refunded Toss member to FREE with 5000 points and keeps the card fields untouched', async () => {
    const outcome = await recoverRefundedTossAccess({ paymentId: 'pay-toss', execute: true });
    expect(outcome).toEqual({ ok: true, status: 'recovered', points: 5000 });
    expect(prisma.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        plan: 'FREE',
        cancelAtPeriodEnd: false,
        nextBillingDate: null,
        pendingPlan: null,
      }),
    }));
    expect(JSON.stringify(prisma.user.updateMany.mock.calls)).not.toContain('tossBillingKey');
    expect(prisma.payment.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.pointHistory.create).toHaveBeenCalledTimes(1);
  });

  it('does not grant points again when the account is already FREE', async () => {
    prisma.user.findUnique.mockResolvedValue({
      plan: 'FREE',
      points: 5000,
      cancelAtPeriodEnd: false,
      nextBillingDate: null,
      pendingPlan: null,
    });
    const outcome = await recoverRefundedTossAccess({ paymentId: 'pay-toss', execute: true });
    expect(outcome).toEqual({ ok: true, status: 'already_recovered', points: 5000 });
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    expect(prisma.pointHistory.create).not.toHaveBeenCalled();
  });

  it('finishes a half-applied recovery once and does not grant again', async () => {
    prisma.user.findUnique.mockResolvedValue({
      plan: 'FREE',
      points: 100000,
      cancelAtPeriodEnd: false,
      nextBillingDate: null,
      pendingPlan: null,
    });
    const outcome = await recoverRefundedTossAccess({ paymentId: 'pay-toss', execute: true });
    expect(outcome).toEqual({ ok: true, status: 'recovered', points: 5000 });
    expect(prisma.pointHistory.create).toHaveBeenCalledTimes(1);
    prisma.user.findUnique.mockResolvedValue({
      plan: 'FREE',
      points: 5000,
      cancelAtPeriodEnd: false,
      nextBillingDate: null,
      pendingPlan: null,
    });
    const second = await recoverRefundedTossAccess({ paymentId: 'pay-toss', execute: true });
    expect(second).toEqual({ ok: true, status: 'already_recovered', points: 5000 });
    expect(prisma.pointHistory.create).toHaveBeenCalledTimes(1);
  });

  it('refuses to change a member whose separate Stripe period is still open', async () => {
    prisma.subscription.findMany.mockResolvedValue([{
      status: 'active',
      stripeSubscriptionId: 'sub_live',
      currentPeriodEnd: new Date('2027-06-01T00:00:00Z'),
      paymentProvider: 'STRIPE',
    }]);
    const outcome = await recoverRefundedTossAccess({ paymentId: 'pay-toss', execute: true });
    expect(outcome).toEqual({ ok: false, code: 'NOT_CURRENT_ACCESS' });
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });
});
