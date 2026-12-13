import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma, invokeTossProxy } = vi.hoisted(() => ({
  invokeTossProxy: vi.fn(),
  prisma: {
    payment: { findUnique: vi.fn(), findMany: vi.fn() },
    paymentCancellation: {
      aggregate: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      groupBy: vi.fn(),
    },
    user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    subscription: { findFirst: vi.fn(), findMany: vi.fn() },
    entitlement: { findMany: vi.fn(), updateMany: vi.fn() },
    pointHistory: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('@/app/lib/prisma', () => ({ prisma }));
vi.mock('@/app/lib/toss/proxy-client', () => ({ invokeTossProxy }));

import { executeTossRefund } from '@/app/lib/toss/execute-refund';

const payment = {
  id: 'pay-1',
  userId: 'user-1',
  amount: 4000,
  plan: 'PRO',
  createdAt: new Date('2026-12-01T00:00:00Z'),
  paymentProvider: 'TOSS',
  tossPaymentKey: 'pay_key',
};

function request(overrides: Record<string, unknown> = {}) {
  return executeTossRefund({
    paymentId: 'pay-1',
    refundRequestId: 'refund-1',
    amount: 1000,
    reason: '부분 환불',
    adminEmail: 'admin@example.com',
    settlement: 'continue_stop',
    ...overrides,
  });
}

describe('executeTossRefund', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.payment.findUnique.mockResolvedValue(payment);
    prisma.payment.findMany.mockResolvedValue([]);
    prisma.paymentCancellation.groupBy.mockResolvedValue([]);
    prisma.paymentCancellation.aggregate.mockResolvedValue({ _sum: { cancelAmount: 0 }, _count: { _all: 0 } });
    prisma.paymentCancellation.findFirst.mockResolvedValue(null);
    prisma.paymentCancellation.create.mockImplementation(async ({ data }) => ({ id: 'cancel-1', ...data }));
    prisma.paymentCancellation.update.mockResolvedValue({});
    prisma.user.findUnique.mockResolvedValue({
      plan: 'PRO',
      points: 0,
      nextBillingDate: new Date('2027-01-01T00:00:00Z'),
    });
    prisma.user.update.mockResolvedValue({});
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    prisma.subscription.findFirst.mockResolvedValue(null);
    prisma.subscription.findMany.mockResolvedValue([]);
    prisma.entitlement.findMany.mockResolvedValue([]);
    prisma.pointHistory.findMany.mockResolvedValue([]);
    prisma.pointHistory.findFirst.mockResolvedValue(null);
    prisma.pointHistory.create.mockResolvedValue({});
    prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));
  });

  it('rejects an empty refund amount before calling Toss', async () => {
    const outcome = await request({ amount: 0 });
    expect(outcome).toMatchObject({ ok: false, code: 'REFUND_AMOUNT_INVALID', tossAttempted: false });
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });

  it('does not resume billing when the customer already cancelled', async () => {
    prisma.user.findUnique.mockResolvedValue({
      plan: 'YEARLY',
      points: 0,
      nextBillingDate: new Date('2027-12-10T00:00:00Z'),
      cancelAtPeriodEnd: true,
    });
    const outcome = await request({ amount: 1000, settlement: 'continue_keep', customerConsent: true });
    expect(outcome).toMatchObject({ ok: false, code: 'CANCEL_ALREADY_SCHEDULED', tossAttempted: false });
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });

  it('rejects a refund above the remaining balance', async () => {
    prisma.paymentCancellation.aggregate.mockResolvedValue({ _sum: { cancelAmount: 3000 }, _count: { _all: 1 } });
    const outcome = await request({ amount: 2000 });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe('CANCEL_EXCEEDS_BALANCE');
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });

  it('records one full refund and ends only the subscription created by that payment', async () => {
    invokeTossProxy.mockResolvedValueOnce({ ok: true, balanceAmount: 4000, uncertain: false });
    invokeTossProxy.mockResolvedValueOnce({
      ok: true,
      uncertain: false,
      balanceAmount: 0,
      transactionKey: 'tx-full',
      code: '',
    });
    const outcome = await request({ amount: 4000, settlement: 'end', reason: '전액 환불' });
    expect(outcome.ok).toBe(true);
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ plan: 'FREE' }) })
    );
    expect(prisma.paymentCancellation.create.mock.calls[0][0].data.idempotencyKey).toBe('refund:refund-1');
  });

  it('does not end a newer paid subscription when an older payment is refunded', async () => {
    prisma.payment.findMany.mockResolvedValue([{ id: 'pay-new', amount: 4000 }]);
    invokeTossProxy.mockResolvedValueOnce({ ok: true, balanceAmount: 4000, uncertain: false });
    invokeTossProxy.mockResolvedValueOnce({
      ok: true,
      uncertain: false,
      balanceAmount: 0,
      transactionKey: 'tx-old',
      code: '',
    });
    const outcome = await request({ amount: 4000, settlement: 'end', reason: '과거 결제 환불' });
    expect(outcome.ok).toBe(true);
    const planWrites = prisma.user.updateMany.mock.calls.filter((call) => call[0].data.plan === 'FREE');
    expect(planWrites).toHaveLength(0);
  });

  it('keeps access after a partial refund and restores held usage once', async () => {
    prisma.pointHistory.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ change: -80000 });
    invokeTossProxy.mockResolvedValueOnce({ ok: true, balanceAmount: 4000, uncertain: false });
    invokeTossProxy.mockResolvedValueOnce({
      ok: true,
      uncertain: false,
      balanceAmount: 3000,
      transactionKey: 'tx-partial',
      code: '',
    });
    const outcome = await request({ amount: 1000, settlement: 'continue_stop' });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.fullRefund).toBe(false);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { points: { increment: 80000 } },
    });
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { cancelAtPeriodEnd: true } })
    );
  });

  it('requires customer consent before keeping renewal', async () => {
    const outcome = await request({ settlement: 'continue_keep', customerConsent: false });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe('CUSTOMER_CONSENT_REQUIRED');
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });

  it('does not send the same refund request twice', async () => {
    prisma.paymentCancellation.findFirst.mockResolvedValue({
      id: 'cancel-1',
      status: 'SUCCEEDED',
      cancelAmount: 1000,
      balanceAmount: 3000,
    });
    const outcome = await request({ amount: 1000 });
    expect(outcome).toMatchObject({ ok: true, alreadyRecorded: true });
    expect(invokeTossProxy).not.toHaveBeenCalled();
    expect(prisma.paymentCancellation.create).not.toHaveBeenCalled();
  });

  it('recovers a lost cancel by the payment balance and keeps the same key', async () => {
    invokeTossProxy.mockResolvedValueOnce({
      ok: true,
      uncertain: false,
      balanceAmount: 0,
      transactionKey: 'tx-recovered',
      code: '',
    });
    const outcome = await request({ amount: 4000, settlement: 'end', reason: '전액 환불' });
    expect(outcome.ok).toBe(true);
    expect(invokeTossProxy).toHaveBeenCalledTimes(1);
    expect(invokeTossProxy.mock.calls[0][0]).toBe('lookup_payment');
  });

  it('keeps the cancellation for review when the ledger update fails', async () => {
    invokeTossProxy.mockResolvedValueOnce({ ok: false, uncertain: true, balanceAmount: null });
    invokeTossProxy.mockResolvedValueOnce({
      ok: true,
      uncertain: false,
      balanceAmount: 0,
      transactionKey: 'tx-lost',
      code: '',
    });
    prisma.paymentCancellation.update.mockRejectedValueOnce(new Error('db down'));
    const outcome = await request({ amount: 4000, settlement: 'end', reason: '전액 환불' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe('REFUND_DB_COMMIT_FAILED');
  });
});
