import { afterAll, describe, expect, it } from 'vitest';
import { prisma } from '@/app/lib/prisma';
import { hardDeleteUserAccountById } from '@/app/lib/delete-user-account';
import { openRestrictedValue } from '@/app/lib/toss/billing-key-secret';

const databaseUrl = process.env.DATABASE_URL ?? '';
const localTestDb =
  databaseUrl.includes('127.0.0.1') && databaseUrl.includes('/excload_payment_test');
const email = 'pay-retention-virtual-20261210@localhost.invalid';

describe.skipIf(!localTestDb)('hard delete keeps commerce ledgers on the local test database', () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('detaches payment records and does not revive autopay for a new signup', async () => {
    const protectedBefore = await prisma.payment.findMany({
      where: {
        email: { in: ['pay-month-20261209@localhost.invalid', 'pay-year-20261209@localhost.invalid'] },
      },
      select: { id: true, email: true, userId: true, amount: true },
    });
    expect(protectedBefore.map((row) => row.email).sort()).toEqual([
      'pay-month-20261209@localhost.invalid',
      'pay-year-20261209@localhost.invalid',
    ]);

    await prisma.user.deleteMany({ where: { email } });
    const user = await prisma.user.create({
      data: {
        email,
        name: '보존가상',
        emailVerified: new Date(),
        plan: 'YEARLY',
        points: 100000,
        subscriptionStatus: 'canceled',
        cancelAtPeriodEnd: true,
        nextBillingDate: new Date('2027-12-10T00:00:00.000Z'),
      },
      select: { id: true },
    });
    const payment = await prisma.payment.create({
      data: {
        userId: user.id,
        email,
        plan: 'YEARLY',
        amount: 40000,
        paymentProvider: 'TOSS',
        tossOrderId: `retention-${user.id}`,
        tossPaymentKey: 'toss_retention_payment_key',
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
      },
      select: { id: true },
    });
    const refund = await prisma.refundRequest.create({
      data: {
        userId: user.id,
        paymentId: payment.id,
        type: 'REFUND',
        status: 'COMPLETED',
        customerReason: '보존 확인용 사유',
        bankName: '테스트은행',
        accountNumber: '110-222-333444',
        accountHolder: '보존가상',
        processedAt: new Date('2026-12-10T12:00:00.000Z'),
      },
      select: { id: true },
    });
    await prisma.paymentCancellation.create({
      data: {
        paymentId: payment.id,
        userId: user.id,
        refundRequestId: refund.id,
        provider: 'TOSS',
        cancelAmount: 10000,
        idempotencyKey: `retention-cancel-${user.id}`,
        status: 'SUCCEEDED',
        balanceAmount: 30000,
        completedAt: new Date('2026-12-10T12:00:00.000Z'),
      },
    });
    await prisma.subscription.create({
      data: {
        userId: user.id,
        stripeCustomerId: `cus_retention_${user.id}`,
        stripeSubscriptionId: `sub_retention_${user.id}`,
        status: 'canceled',
        paymentProvider: 'TOSS',
        tossBillingKey: 'billing_should_not_survive',
      },
    });
    await prisma.paymentAttempt.create({
      data: {
        userId: user.id,
        attemptType: 'CARD_REGISTER',
        status: 'SUCCEEDED',
        orderId: `retention-${user.id}`,
        billingKeyForRecovery: 'recovery_should_not_survive',
        tossPaymentKey: 'toss_retention_payment_key',
      },
    });

    await hardDeleteUserAccountById(user.id);

    const deleted = await prisma.user.findUnique({ where: { id: user.id }, select: { id: true } });
    expect(deleted).toBeNull();
    const kept = await prisma.payment.findUnique({
      where: { id: payment.id },
      select: {
        userId: true,
        email: true,
        amount: true,
        tossPaymentKey: true,
        tossOrderId: true,
        retentionSubjectId: true,
        retainUntil: true,
      },
    });
    expect(kept).toMatchObject({
      userId: null,
      email: '',
      amount: 40000,
      tossPaymentKey: 'toss_retention_payment_key',
      tossOrderId: `retention-${user.id}`,
    });
    expect(kept?.retentionSubjectId).toBeTruthy();
    expect(kept?.retainUntil?.toISOString()).toBe('2031-12-10T12:00:00.000Z');

    const keptRefund = await prisma.refundRequest.findUnique({
      where: { id: refund.id },
      select: {
        userId: true,
        customerReason: true,
        bankName: true,
        accountNumber: true,
        accountHolder: true,
        status: true,
      },
    });
    expect(keptRefund).toMatchObject({
      userId: null,
      customerReason: '보존 확인용 사유',
      bankName: null,
      accountNumber: null,
      accountHolder: null,
      status: 'COMPLETED',
    });
    expect(await prisma.paymentCancellation.count({ where: { paymentId: payment.id } })).toBe(1);
    expect(await prisma.paymentAttempt.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.subscription.count({ where: { userId: user.id } })).toBe(0);

    const subject = await prisma.commerceRetentionSubject.findUnique({
      where: { id: kept?.retentionSubjectId ?? '' },
      select: { emailSeal: true, nameSeal: true },
    });
    expect(openRestrictedValue(subject?.emailSeal)).toBe(email);
    expect(openRestrictedValue(subject?.nameSeal)).toBe('보존가상');
    const contract = await prisma.commerceContractRecord.findFirst({
      where: { retentionSubjectId: kept?.retentionSubjectId ?? '', sourceId: { startsWith: 'account:' } },
      select: { plan: true, externalSubscriptionId: true },
    });
    expect(contract).toMatchObject({ plan: 'YEARLY', externalSubscriptionId: null });
    const storedContract = JSON.stringify(
      await prisma.commerceContractRecord.findMany({ where: { retentionSubjectId: kept?.retentionSubjectId ?? '' } }),
    );
    expect(storedContract).not.toContain('billing_should_not_survive');
    expect(storedContract).not.toContain('cus_retention_');

    const rejoined = await prisma.user.create({
      data: { email, emailVerified: new Date(), plan: 'FREE', points: 5000 },
      select: { id: true, plan: true, tossBillingKey: true, cancelAtPeriodEnd: true },
    });
    expect(rejoined.plan).toBe('FREE');
    expect(rejoined.tossBillingKey).toBeNull();
    expect(rejoined.cancelAtPeriodEnd).toBe(false);
    expect(await prisma.payment.count({ where: { userId: rejoined.id } })).toBe(0);
    await prisma.user.delete({ where: { id: rejoined.id } });

    const protectedAfter = await prisma.payment.findMany({
      where: { id: { in: protectedBefore.map((row) => row.id) } },
      select: { id: true, userId: true, amount: true },
    });
    expect(protectedAfter).toEqual(
      protectedBefore.map((row) => ({ id: row.id, userId: row.userId, amount: row.amount })),
    );
  });
});
