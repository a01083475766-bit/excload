import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeTossBillingCharge } from '@/app/lib/toss/execute-billing-charge';
import { sealBillingKey } from '@/app/lib/toss/billing-key-secret';
import { PAYMENT_SYSTEM_MESSAGE, PAYMENT_UNKNOWN_MESSAGE } from '@/app/lib/toss/messages';

const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');

const { prisma, invokeTossProxy, notifyPaymentAlert } = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    refundRequest: { findFirst: vi.fn() },
    payment: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
    paymentAttempt: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    pointHistory: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  invokeTossProxy: vi.fn(),
  notifyPaymentAlert: vi.fn(),
}));

vi.mock('@/app/lib/prisma', () => ({ prisma }));
vi.mock('@/app/lib/toss/proxy-client', () => ({ invokeTossProxy }));
vi.mock('@/app/lib/toss/alerts', () => ({ notifyPaymentAlert }));

const user = {
  id: 'user1',
  email: 'member@example.com',
  name: '회원',
  plan: 'FREE',
  points: 0,
  tossBillingKey: 'billing_test_key',
  pendingPlan: null,
  pendingPlanApplyAt: null,
  cancelAtPeriodEnd: false,
  subscriptionStatus: 'active',
  nextPointDate: null,
};

describe('executeTossBillingCharge', () => {
  afterEach(() => {
    delete process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    user.tossBillingKey = sealBillingKey('billing_test_key') || '';
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.user.update.mockResolvedValue({});
    prisma.refundRequest.findFirst.mockResolvedValue(null);
    prisma.paymentAttempt.findFirst.mockResolvedValue(null);
    prisma.paymentAttempt.create.mockImplementation(async ({ data }) => ({
      id: 'attempt-1',
      reconcileCount: 0,
      tossPaymentKey: null,
      ...data,
    }));
    prisma.paymentAttempt.update.mockResolvedValue({});
    prisma.paymentAttempt.updateMany.mockResolvedValue({ count: 1 });
    prisma.payment.findUnique.mockResolvedValue(null);
    prisma.$transaction.mockImplementation(async (fn) =>
      fn({
        payment: prisma.payment,
        user: {
          findUnique: vi.fn().mockResolvedValue({ points: 0, nextPointDate: null }),
          update: vi.fn(),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        pointHistory: prisma.pointHistory,
      })
    );
  });

  it('charges once and reuses the same order when the result is uncertain', async () => {
    invokeTossProxy
      .mockResolvedValueOnce({
        ok: false,
        httpStatus: 0,
        code: 'PROXY_UNAVAILABLE',
        message: '',
        uncertain: true,
        status: '',
        paymentKey: '',
        billingKey: '',
        orderId: '',
        totalAmount: null,
      })
      .mockResolvedValueOnce({
        ok: false,
        httpStatus: 404,
        code: 'NOT_FOUND_PAYMENT',
        message: '',
        uncertain: false,
        status: '',
        paymentKey: '',
        billingKey: '',
        orderId: '',
        totalAmount: null,
      })
      .mockResolvedValueOnce({
        ok: true,
        httpStatus: 200,
        code: '',
        message: '',
        uncertain: false,
        status: 'DONE',
        paymentKey: 'pay_1',
        billingKey: '',
        orderId: 'kept',
        totalAmount: 4000,
      });

    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome.ok).toBe(true);
    const chargeCalls = invokeTossProxy.mock.calls.filter((call) => call[0] === 'charge');
    expect(chargeCalls).toHaveLength(2);
    expect(chargeCalls[0][1].orderId).toBe(chargeCalls[1][1].orderId);
    expect(chargeCalls[0][1].idempotencyKey).toBe(chargeCalls[1][1].idempotencyKey);
    expect(chargeCalls[0][1].amount).toBe(4000);
    expect(String(chargeCalls[0][1].billingKey)).not.toContain('undefined');
    expect(prisma.payment.create).toHaveBeenCalledTimes(1);
    expect(prisma.pointHistory.create).toHaveBeenCalledTimes(1);
  });

  it('does not grant points again when the order is already stored', async () => {
    prisma.paymentAttempt.findFirst.mockResolvedValue({
      id: 'attempt-1',
      userId: 'user1',
      orderId: 'toss_user1_existing',
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
      plan: 'PRO',
      resultingPlan: 'PRO',
      amount: 4000,
      scheduledNextPointDate: new Date('2027-01-01T00:00:00.000Z'),
      reconcileCount: 0,
      status: 'NEEDS_REVIEW',
      tossPaymentKey: null,
    });
    invokeTossProxy.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      code: '',
      message: '',
      uncertain: false,
      status: 'DONE',
      paymentKey: 'pay_1',
      billingKey: '',
      orderId: 'toss_user1_existing',
      totalAmount: 4000,
    });
    prisma.payment.findUnique.mockResolvedValue({ id: 'payment-1' });

    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome.ok).toBe(true);
    expect(invokeTossProxy).toHaveBeenCalledWith('lookup', { orderId: 'toss_user1_existing' });
    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(prisma.pointHistory.create).not.toHaveBeenCalled();
  });

  it('does not create a new order when recovery stays uncertain', async () => {
    prisma.paymentAttempt.findFirst.mockResolvedValue({
      id: 'attempt-1',
      userId: 'user1',
      orderId: 'toss_user1_existing',
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
      plan: 'PRO',
      resultingPlan: 'PRO',
      amount: 4000,
      scheduledNextPointDate: new Date('2027-01-01T00:00:00.000Z'),
      reconcileCount: 1,
      status: 'NEEDS_REVIEW',
      tossPaymentKey: null,
    });
    invokeTossProxy.mockResolvedValue({
      ok: false,
      httpStatus: 0,
      code: 'PROXY_UNAVAILABLE',
      message: '',
      uncertain: true,
      status: '',
      paymentKey: '',
      billingKey: '',
      orderId: '',
      totalAmount: null,
    });

    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error).toBe(PAYMENT_UNKNOWN_MESSAGE);
      expect(outcome.uncertain).toBe(true);
    }
    expect(invokeTossProxy.mock.calls.some((call) => call[0] === 'charge')).toBe(false);
    expect(prisma.paymentAttempt.create).not.toHaveBeenCalled();
  });

  it('does not charge a yearly member from the monthly point date', async () => {
    prisma.user.findUnique.mockResolvedValue({
      ...user,
      plan: 'YEARLY',
      nextPointDate: new Date('2026-12-01T00:00:00.000Z'),
      nextBillingDate: new Date('2027-12-01T00:00:00.000Z'),
    });
    const outcome = await executeTossBillingCharge({
      userId: 'user1',
      isRenewal: true,
      attemptType: 'RENEWAL',
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe('RENEWAL_NOT_DUE');
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });

  it('charges a due yearly member 40000 won', async () => {
    prisma.user.findUnique.mockResolvedValue({
      ...user,
      plan: 'YEARLY',
      nextPointDate: new Date('2026-12-01T00:00:00.000Z'),
      nextBillingDate: new Date('2026-12-01T00:00:00.000Z'),
    });
    prisma.payment.findFirst.mockResolvedValue({ id: 'paid-1' });
    invokeTossProxy.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      code: '',
      message: '',
      uncertain: false,
      status: 'DONE',
      paymentKey: 'pay_year',
      billingKey: '',
      orderId: 'year-order',
      totalAmount: 40000,
    });
    const outcome = await executeTossBillingCharge({
      userId: 'user1',
      isRenewal: true,
      attemptType: 'RENEWAL',
    });
    expect(outcome.ok).toBe(true);
    expect(invokeTossProxy).toHaveBeenCalledWith(
      'charge',
      expect.objectContaining({ amount: 40000 })
    );
    expect(invokeTossProxy.mock.calls.some((call) => call[1]?.amount === 4000)).toBe(false);
    const created = prisma.paymentAttempt.create.mock.calls[0][0].data;
    expect(created.billingCycleKey).toBe('renew:user1:2026-12-01T00:00:00.000Z');
    expect(created.amount).toBe(40000);
    const storedBilling = created.scheduledNextBillingDate as Date;
    const storedPoint = created.scheduledNextPointDate as Date;
    expect(storedBilling.getTime() - Date.now()).toBeGreaterThan(360 * 24 * 60 * 60 * 1000);
    expect(storedPoint.getTime() - Date.now()).toBeLessThan(40 * 24 * 60 * 60 * 1000);
  });

  it('does not apply a second usage reset when the yearly renewal overlaps a monthly reset', async () => {
    const futurePoint = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    const userUpdate = vi.fn();
    const userUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
    prisma.user.findUnique.mockResolvedValue({
      ...user,
      plan: 'YEARLY',
      points: 42000,
      nextPointDate: futurePoint,
      nextBillingDate: new Date('2026-12-01T00:00:00.000Z'),
    });
    prisma.payment.findFirst.mockResolvedValue({ id: 'paid-1' });
    prisma.$transaction.mockImplementationOnce(async (fn) =>
      fn({
        payment: prisma.payment,
        user: {
          findUnique: vi.fn().mockResolvedValue({ points: 42000, nextPointDate: futurePoint }),
          update: userUpdate,
          updateMany: userUpdateMany,
        },
        pointHistory: prisma.pointHistory,
      })
    );
    invokeTossProxy.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      code: '',
      message: '',
      uncertain: false,
      status: 'DONE',
      paymentKey: 'pay_year_overlap',
      billingKey: '',
      orderId: 'year-overlap',
      totalAmount: 40000,
    });
    const outcome = await executeTossBillingCharge({
      userId: 'user1',
      isRenewal: true,
      attemptType: 'RENEWAL',
    });
    expect(outcome.ok).toBe(true);
    expect(invokeTossProxy).toHaveBeenCalledWith(
      'charge',
      expect.objectContaining({ amount: 40000 })
    );
    expect(userUpdateMany).not.toHaveBeenCalled();
    expect(prisma.pointHistory.create).not.toHaveBeenCalled();
    const billingUpdate = userUpdate.mock.calls[0][0].data;
    expect(billingUpdate.points).toBeUndefined();
    expect(billingUpdate.nextPointDate).toBeUndefined();
    expect(billingUpdate.nextBillingDate).toBeInstanceOf(Date);
  });

  it('keeps one order id when two checkouts hit the unique cycle key', async () => {
    prisma.paymentAttempt.create.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    prisma.paymentAttempt.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'winner',
        userId: 'user1',
        orderId: 'toss_user1_winner',
        idempotencyKey: '22222222-2222-4222-8222-222222222222',
        plan: 'PRO',
        resultingPlan: 'PRO',
        amount: 4000,
        status: 'PENDING',
        reconcileCount: 0,
        tossPaymentKey: null,
        scheduledNextPointDate: new Date('2027-01-08T00:00:00.000Z'),
        scheduledNextBillingDate: new Date('2027-01-08T00:00:00.000Z'),
      });
    invokeTossProxy
      .mockResolvedValueOnce({
        ok: false,
        httpStatus: 404,
        code: 'NOT_FOUND_PAYMENT',
        message: '',
        uncertain: false,
        status: '',
        paymentKey: '',
        billingKey: '',
        orderId: '',
        totalAmount: null,
      })
      .mockResolvedValueOnce({
        ok: true,
        httpStatus: 200,
        code: '',
        message: '',
        uncertain: false,
        status: 'DONE',
        paymentKey: 'pay_winner',
        billingKey: '',
        orderId: 'toss_user1_winner',
        totalAmount: 4000,
      });
    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.orderId).toBe('toss_user1_winner');
    expect(invokeTossProxy).toHaveBeenCalledWith(
      'charge',
      expect.objectContaining({ orderId: 'toss_user1_winner', amount: 4000 })
    );
    expect(prisma.paymentAttempt.create).toHaveBeenCalledTimes(1);
  });

  it('uses the same renewal cycle for cron and a manual retry', async () => {
    const due = new Date('2026-12-01T00:00:00.000Z');
    prisma.user.findUnique.mockResolvedValue({
      ...user,
      plan: 'PRO',
      nextBillingDate: due,
      nextPointDate: due,
    });
    prisma.payment.findFirst.mockResolvedValue({ id: 'paid-1' });
    invokeTossProxy.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      code: '',
      message: '',
      uncertain: false,
      status: 'DONE',
      paymentKey: 'pay_renew',
      billingKey: '',
      orderId: 'renew-order',
      totalAmount: 4000,
    });
    await executeTossBillingCharge({ userId: 'user1', isRenewal: true, attemptType: 'RENEWAL' });
    const firstKey = prisma.paymentAttempt.create.mock.calls[0][0].data.billingCycleKey;
    prisma.paymentAttempt.findFirst.mockResolvedValue(null);
    prisma.paymentAttempt.create.mockClear();
    await executeTossBillingCharge({ userId: 'user1', isRenewal: true, attemptType: 'MANUAL_RETRY' });
    const secondKey = prisma.paymentAttempt.create.mock.calls[0][0].data.billingCycleKey;
    expect(firstKey).toBe('renew:user1:2026-12-01T00:00:00.000Z');
    expect(secondKey).toBe(firstKey);
    expect(invokeTossProxy.mock.calls.filter((call) => call[1]?.amount === 40000)).toHaveLength(0);
  });

  it('keeps the order in review when the database write fails after approval', async () => {
    prisma.$transaction.mockRejectedValueOnce(new Error('connection lost'));
    invokeTossProxy.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      code: '',
      message: '',
      uncertain: false,
      status: 'DONE',
      paymentKey: 'pay_db',
      billingKey: '',
      orderId: 'db-order',
      totalAmount: 4000,
    });
    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe('DB_COMMIT_FAILED');
      expect(outcome.uncertain).toBe(true);
    }
    expect(prisma.paymentAttempt.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'NEEDS_REVIEW', errorCode: 'DB_COMMIT_FAILED' }),
      })
    );
    expect(invokeTossProxy.mock.calls.filter((call) => call[0] === 'charge')).toHaveLength(1);
  });

  it('does not leave a payment when the point grant fails inside the transaction', async () => {
    prisma.$transaction.mockImplementationOnce(async (fn) =>
      fn({
        payment: prisma.payment,
        user: {
          findUnique: vi.fn().mockResolvedValue({ points: 0, nextPointDate: null }),
          update: vi.fn(),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        pointHistory: { create: vi.fn().mockRejectedValue(new Error('point write failed')) },
      })
    );
    invokeTossProxy.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      code: '',
      message: '',
      uncertain: false,
      status: 'DONE',
      paymentKey: 'pay_point',
      billingKey: '',
      orderId: 'point-order',
      totalAmount: 4000,
    });
    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe('DB_COMMIT_FAILED');
    expect(prisma.payment.create).toHaveBeenCalledTimes(1);
    expect(prisma.pointHistory.create).not.toHaveBeenCalled();
  });

  it('mints a replacement order only after an expired idempotency key is confirmed absent', async () => {
    const stale = {
      id: 'stale',
      userId: 'user1',
      orderId: 'toss_user1_stale',
      idempotencyKey: '33333333-3333-4333-8333-333333333333',
      plan: 'PRO',
      resultingPlan: 'PRO',
      amount: 4000,
      status: 'NEEDS_REVIEW',
      reconcileCount: 1,
      tossPaymentKey: null,
      createdAt: new Date(Date.now() - 16 * 24 * 60 * 60 * 1000),
      scheduledNextPointDate: new Date('2027-01-01T00:00:00.000Z'),
      scheduledNextBillingDate: new Date('2027-01-01T00:00:00.000Z'),
    };
    prisma.paymentAttempt.findFirst.mockResolvedValueOnce(stale).mockResolvedValueOnce(null);
    invokeTossProxy
      .mockResolvedValueOnce({
        ok: false,
        httpStatus: 404,
        code: 'NOT_FOUND_PAYMENT',
        message: '',
        uncertain: false,
        status: '',
        paymentKey: '',
        billingKey: '',
        orderId: '',
        totalAmount: null,
      })
      .mockResolvedValueOnce({
        ok: true,
        httpStatus: 200,
        code: '',
        message: '',
        uncertain: false,
        status: 'DONE',
        paymentKey: 'pay_new',
        billingKey: '',
        orderId: 'new',
        totalAmount: 4000,
      });
    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome.ok).toBe(true);
    expect(prisma.paymentAttempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'stale', status: 'NEEDS_REVIEW' }),
        data: expect.objectContaining({ billingCycleKey: null, errorCode: 'IDEMPOTENCY_EXPIRED' }),
      })
    );
    const charge = invokeTossProxy.mock.calls.find((call) => call[0] === 'charge');
    expect(charge?.[1].orderId).not.toBe('toss_user1_stale');
    expect(charge?.[1].orderId.startsWith('toss_user1_')).toBe(true);
  });

  it('does not mint a new order when an expired attempt cannot be looked up', async () => {
    prisma.paymentAttempt.findFirst.mockResolvedValue({
      id: 'stale',
      userId: 'user1',
      orderId: 'toss_user1_stale',
      idempotencyKey: '33333333-3333-4333-8333-333333333333',
      plan: 'PRO',
      resultingPlan: 'PRO',
      amount: 4000,
      status: 'NEEDS_REVIEW',
      reconcileCount: 1,
      tossPaymentKey: null,
      createdAt: new Date(Date.now() - 16 * 24 * 60 * 60 * 1000),
      scheduledNextPointDate: new Date('2027-01-01T00:00:00.000Z'),
      scheduledNextBillingDate: new Date('2027-01-01T00:00:00.000Z'),
    });
    invokeTossProxy.mockResolvedValue({
      ok: false,
      httpStatus: 0,
      code: 'PROXY_UNAVAILABLE',
      message: '',
      uncertain: true,
      status: '',
      paymentKey: '',
      billingKey: '',
      orderId: '',
      totalAmount: null,
    });
    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe('IDEMPOTENCY_EXPIRED');
    expect(prisma.paymentAttempt.create).not.toHaveBeenCalled();
    expect(invokeTossProxy.mock.calls.some((call) => call[0] === 'charge')).toBe(false);
  });

  it('returns the existing success when a paid user repeats the initial charge', async () => {
    prisma.user.findUnique.mockResolvedValueOnce(user).mockResolvedValueOnce({ plan: 'PRO' });
    prisma.paymentAttempt.findFirst.mockResolvedValue({
      id: 'done',
      userId: 'user1',
      orderId: 'toss_user1_done',
      idempotencyKey: '44444444-4444-4444-8444-444444444444',
      plan: 'PRO',
      resultingPlan: 'PRO',
      amount: 4000,
      status: 'SUCCEEDED',
      reconcileCount: 0,
      tossPaymentKey: 'local_mock_payment',
      createdAt: new Date(),
      scheduledNextPointDate: new Date(),
      scheduledNextBillingDate: new Date(),
    });
    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome).toMatchObject({ ok: true, orderId: 'toss_user1_done', amount: 4000 });
    expect(prisma.paymentAttempt.updateMany).not.toHaveBeenCalled();
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });

  it('charges with the decrypted billing key and does not send the ciphertext', async () => {
    invokeTossProxy.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      code: '',
      message: '',
      uncertain: false,
      status: 'DONE',
      paymentKey: 'pay_sealed',
      billingKey: '',
      orderId: 'sealed-order',
      totalAmount: 4000,
    });
    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome.ok).toBe(true);
    const charge = invokeTossProxy.mock.calls.find((call) => call[0] === 'charge');
    expect(charge?.[1].billingKey).toBe('billing_test_key');
    expect(String(charge?.[1].billingKey).startsWith('v1.')).toBe(false);
  });

  it('blocks the charge when the stored billing key cannot be decrypted', async () => {
    prisma.user.findUnique.mockResolvedValue({
      ...user,
      tossBillingKey: 'v1.bad.tag.cipher',
    });
    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe('BILLING_KEY_DECRYPT_FAILED');
      expect(outcome.error).toBe(PAYMENT_SYSTEM_MESSAGE);
    }
    expect(invokeTossProxy).not.toHaveBeenCalled();
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paymentFailureClass: 'system' }),
      })
    );
  });

  it('does not charge a monthly or yearly renewal after cancellation is scheduled', async () => {
    for (const plan of ['PRO', 'YEARLY'] as const) {
      invokeTossProxy.mockClear();
      prisma.user.findUnique.mockResolvedValue({
        ...user,
        plan,
        cancelAtPeriodEnd: true,
        nextBillingDate: new Date('2020-01-01T00:00:00.000Z'),
      });
      const outcome = await executeTossBillingCharge({
        userId: 'user1',
        isRenewal: true,
        attemptType: 'RENEWAL',
      });
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.code).toBe('CANCEL_SCHEDULED');
      expect(invokeTossProxy).not.toHaveBeenCalled();
    }
  });

  it('does not charge while a refund request is open', async () => {
    prisma.refundRequest.findFirst.mockResolvedValue({ id: 'refund-1', status: 'REQUESTED' });
    const outcome = await executeTossBillingCharge({
      userId: 'user1',
      isRenewal: true,
      attemptType: 'RENEWAL',
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe('REFUND_IN_PROGRESS');
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });

  it('does not charge after the stored card key is removed', async () => {
    prisma.user.findUnique.mockResolvedValue({ ...user, tossBillingKey: null });
    const outcome = await executeTossBillingCharge({
      userId: 'user1',
      isRenewal: true,
      attemptType: 'RENEWAL',
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe('BILLING_KEY_MISSING');
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });

  it('reseals a legacy plaintext billing key before charging', async () => {
    prisma.user.findUnique.mockResolvedValue({
      ...user,
      tossBillingKey: 'billing_legacy_plain',
    });
    invokeTossProxy.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      code: '',
      message: '',
      uncertain: false,
      status: 'DONE',
      paymentKey: 'pay_legacy',
      billingKey: '',
      orderId: 'legacy-order',
      totalAmount: 4000,
    });
    const outcome = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
    expect(outcome.ok).toBe(true);
    const saved = prisma.user.update.mock.calls[0][0].data.tossBillingKey as string;
    expect(saved.startsWith('v1.')).toBe(true);
    expect(saved).not.toContain('billing_legacy_plain');
    expect(invokeTossProxy).toHaveBeenCalledWith(
      'charge',
      expect.objectContaining({ billingKey: 'billing_legacy_plain', amount: 4000 })
    );
  });
});
