import { afterEach, describe, expect, it } from 'vitest';
import {
  addUtcYears,
  buildCommerceRetentionPlan,
  commerceSubjectKey,
  detachedLedgerExpired,
  disputeTextReadyToClear,
  needsCommerceRetention,
} from '@/app/lib/commerce-retention';

const KEY = Buffer.alloc(32, 9).toString('base64');
const NOW = new Date('2026-12-10T12:00:00.000Z');

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-old',
    email: 'retain-user@localhost.invalid',
    name: '보존테스트',
    plan: 'YEARLY',
    subscriptionStatus: 'canceled',
    cancelAtPeriodEnd: true,
    nextBillingDate: new Date('2027-12-10T00:00:00.000Z'),
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: new Date('2026-12-03T00:00:00.000Z'),
    ...overrides,
  };
}

describe('commerce retention plan', () => {
  afterEach(() => {
    delete process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY;
  });

  it('keeps payment identity for five years and dispute text for three', () => {
    const paid = new Date('2026-06-01T00:00:00.000Z');
    const processed = new Date('2026-06-20T00:00:00.000Z');
    expect(addUtcYears(paid, 5).toISOString()).toBe('2031-06-01T00:00:00.000Z');
    expect(addUtcYears(processed, 3).toISOString()).toBe('2029-06-20T00:00:00.000Z');
    expect(addUtcYears(new Date('2024-02-29T00:00:00.000Z'), 1).toISOString()).toBe('2025-02-28T00:00:00.000Z');
  });

  it('does not retain a free account that never paid', () => {
    expect(
      needsCommerceRetention({
        plan: 'FREE',
        paymentCount: 0,
        cancellationCount: 0,
        refundCount: 0,
        subscriptionCount: 0,
      }),
    ).toBe(false);
    const plan = buildCommerceRetentionPlan({
      user: account({ plan: 'FREE', nextBillingDate: null, cancelAtPeriodEnd: false }),
      payments: [],
      cancellations: [],
      refunds: [],
      subscriptions: [],
      attempts: [],
      now: NOW,
    });
    expect(plan).toEqual({ ok: true, retain: false });
  });

  it('detaches ledgers without billing keys, bank accounts, or plaintext identity', () => {
    process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY = KEY;
    const plan = buildCommerceRetentionPlan({
      user: account(),
      payments: [
        {
          id: 'pay-1',
          createdAt: new Date('2026-06-01T00:00:00.000Z'),
          paymentProvider: 'TOSS',
          tossPaymentKey: null,
          tossOrderId: 'order-1',
        },
      ],
      cancellations: [
        {
          id: 'cancel-1',
          paymentId: 'pay-1',
          createdAt: new Date('2026-06-10T00:00:00.000Z'),
          completedAt: new Date('2026-06-10T00:00:00.000Z'),
        },
      ],
      refunds: [
        {
          id: 'refund-1',
          paymentId: 'pay-1',
          createdAt: new Date('2026-06-10T00:00:00.000Z'),
          processedAt: new Date('2026-06-11T00:00:00.000Z'),
        },
      ],
      subscriptions: [
        {
          id: 'sub-1',
          paymentProvider: 'STRIPE',
          status: 'canceled',
          cancelAtPeriodEnd: true,
          currentPeriodStart: new Date('2026-01-01T00:00:00.000Z'),
          currentPeriodEnd: new Date('2027-01-01T00:00:00.000Z'),
          stripeSubscriptionId: 'sub_stripe_1',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          tossBillingKey: 'billing_secret_value',
          stripeCustomerId: 'cus_secret',
        } as never,
      ],
      attempts: [
        {
          status: 'SUCCEEDED',
          orderId: 'order-1',
          tossPaymentKey: 'toss_payment_key_1',
          billingKeyForRecovery: 'billing_recovery_secret',
        } as never,
      ],
      now: NOW,
    });

    expect(plan.ok && plan.retain).toBe(true);
    if (!plan.ok || !plan.retain) return;
    expect(plan.subjectKey).toBe(commerceSubjectKey('user-old'));
    expect(plan.subjectKey).not.toBe(commerceSubjectKey('user-new'));
    expect(plan.payments[0]).toMatchObject({
      id: 'pay-1',
      tossPaymentKey: 'toss_payment_key_1',
      retainUntil: new Date('2031-06-11T00:00:00.000Z'),
    });
    expect(plan.refunds[0].disputeTextRetainUntil.toISOString()).toBe('2029-06-11T00:00:00.000Z');
    expect(plan.refunds[0].retainUntil.toISOString()).toBe('2031-06-11T00:00:00.000Z');
    expect(plan.contracts.find((row) => row.sourceId === 'sub-1')?.externalSubscriptionId).toBe('sub_stripe_1');
    const accountContract = plan.contracts.find((row) => row.sourceId === 'account:user-old');
    expect(accountContract).toMatchObject({ plan: 'YEARLY', cancelAtPeriodEnd: true, provider: 'TOSS' });

    const serialized = JSON.stringify(plan);
    expect(serialized).not.toContain('retain-user@localhost.invalid');
    expect(serialized).not.toContain('보존테스트');
    expect(serialized).not.toContain('billing_secret_value');
    expect(serialized).not.toContain('billing_recovery_secret');
    expect(serialized).not.toContain('cus_secret');
    expect(serialized).not.toContain('110-222-333');
    expect(plan.emailSeal.startsWith('v1.')).toBe(true);
  });

  it('stops deletion when the retention seal key is missing', () => {
    const plan = buildCommerceRetentionPlan({
      user: account({ plan: 'PRO' }),
      payments: [],
      cancellations: [],
      refunds: [],
      subscriptions: [],
      attempts: [],
      now: NOW,
    });
    expect(plan).toEqual({ ok: false, code: 'RETENTION_KEY_MISSING' });
  });

  it('does not expire a ledger that still belongs to a login account', () => {
    const past = new Date('2020-01-01T00:00:00.000Z');
    expect(detachedLedgerExpired({ userId: 'user-live', retainUntil: past }, NOW)).toBe(false);
    expect(detachedLedgerExpired({ userId: null, retainUntil: null }, NOW)).toBe(false);
    expect(detachedLedgerExpired({ userId: null, retainUntil: past }, NOW)).toBe(true);
    expect(
      disputeTextReadyToClear(
        {
          userId: 'user-live',
          disputeTextRetainUntil: past,
          customerReason: '불만',
          reason: null,
          bankName: '은행',
          accountNumber: '110-222-333',
          accountHolder: '홍길동',
        },
        NOW,
      ),
    ).toBe(false);
    expect(
      disputeTextReadyToClear(
        {
          userId: null,
          disputeTextRetainUntil: past,
          customerReason: '불만',
          reason: '안내',
          bankName: null,
          accountNumber: null,
          accountHolder: null,
        },
        NOW,
      ),
    ).toBe(true);
  });
});
