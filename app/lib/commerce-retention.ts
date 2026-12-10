import { createHash } from 'crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/app/lib/prisma';
import { hasRestrictedSealKey, sealRestrictedValue } from '@/app/lib/toss/billing-key-secret';

/** 전자상거래법 시행령: 계약·청약철회, 대금결제·공급 기록 */
export const COMMERCE_PAYMENT_RETENTION_YEARS = 5;
/** 전자상거래법 시행령: 소비자 불만·분쟁처리 기록 */
export const COMMERCE_DISPUTE_RETENTION_YEARS = 3;
export const REDACTED_PAYMENT_EMAIL = '';

export function addUtcYears(date: Date, years: number): Date {
  const next = new Date(date.getTime());
  const day = next.getUTCDate();
  next.setUTCFullYear(next.getUTCFullYear() + years);
  if (next.getUTCDate() !== day) next.setUTCDate(0);
  return next;
}

export function commerceSubjectKey(userId: string): string {
  return createHash('sha256').update(`commerce-subject:${userId}`).digest('hex');
}

export function needsCommerceRetention(input: {
  plan: string;
  paymentCount: number;
  cancellationCount: number;
  refundCount: number;
  subscriptionCount: number;
}): boolean {
  if (input.plan === 'PRO' || input.plan === 'YEARLY') return true;
  return input.paymentCount + input.cancellationCount + input.refundCount + input.subscriptionCount > 0;
}

export function canSealCommerceIdentity(): boolean {
  return hasRestrictedSealKey();
}

/** 로그인 계정에 아직 묶인 원장과 보존 기한이 없는 행은 삭제하지 않는다. */
export function detachedLedgerExpired(
  row: { userId: string | null; retainUntil: Date | null },
  now: Date,
): boolean {
  return row.userId == null && row.retainUntil != null && row.retainUntil.getTime() <= now.getTime();
}

export function disputeTextReadyToClear(
  row: {
    userId: string | null;
    disputeTextRetainUntil: Date | null;
    customerReason: string | null;
    reason: string | null;
    bankName: string | null;
    accountNumber: string | null;
    accountHolder: string | null;
  },
  now: Date,
): boolean {
  if (row.userId != null || row.disputeTextRetainUntil == null) return false;
  if (row.disputeTextRetainUntil.getTime() > now.getTime()) return false;
  return Boolean(row.customerReason || row.reason || row.bankName || row.accountNumber || row.accountHolder);
}

type AccountRow = {
  id: string;
  email: string;
  name: string | null;
  plan: string;
  subscriptionStatus: string;
  cancelAtPeriodEnd: boolean;
  nextBillingDate: Date | null;
  createdAt: Date;
  deletedAt: Date | null;
};

type PaymentRow = {
  id: string;
  createdAt: Date;
  paymentProvider: string | null;
  tossPaymentKey: string | null;
  tossOrderId: string | null;
};

type CancellationRow = {
  id: string;
  paymentId: string;
  createdAt: Date;
  completedAt: Date | null;
};

type RefundRow = {
  id: string;
  paymentId: string | null;
  createdAt: Date;
  processedAt: Date | null;
};

type SubscriptionRow = {
  id: string;
  paymentProvider: string | null;
  status: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  stripeSubscriptionId: string;
  createdAt: Date;
};

type AttemptRow = {
  status: string;
  orderId: string | null;
  tossPaymentKey: string | null;
};

export type CommerceContractSnapshot = {
  sourceId: string;
  provider: string | null;
  plan: string | null;
  status: string | null;
  cancelAtPeriodEnd: boolean;
  periodStart: Date | null;
  periodEnd: Date | null;
  externalSubscriptionId: string | null;
  contractedAt: Date;
  retainUntil: Date;
};

export type CommerceRetentionPlan =
  | { ok: true; retain: false }
  | { ok: false; code: 'RETENTION_KEY_MISSING' }
  | {
      ok: true;
      retain: true;
      subjectKey: string;
      emailSeal: string;
      nameSeal: string | null;
      withdrawnAt: Date | null;
      purgedAt: Date;
      retainUntil: Date;
      payments: Array<{ id: string; tossPaymentKey: string | null; retainUntil: Date }>;
      cancellations: Array<{ id: string; retainUntil: Date }>;
      refunds: Array<{ id: string; retainUntil: Date; disputeTextRetainUntil: Date }>;
      contracts: CommerceContractSnapshot[];
    };

function later(left: Date, right: Date | null | undefined): Date {
  if (!right || right.getTime() <= left.getTime()) return left;
  return right;
}

export function buildCommerceRetentionPlan(input: {
  user: AccountRow;
  payments: PaymentRow[];
  cancellations: CancellationRow[];
  refunds: RefundRow[];
  subscriptions: SubscriptionRow[];
  attempts: AttemptRow[];
  now?: Date;
}): CommerceRetentionPlan {
  const now = input.now ?? new Date();
  if (
    !needsCommerceRetention({
      plan: input.user.plan,
      paymentCount: input.payments.length,
      cancellationCount: input.cancellations.length,
      refundCount: input.refunds.length,
      subscriptionCount: input.subscriptions.length,
    })
  ) {
    return { ok: true, retain: false };
  }

  const emailSeal = sealRestrictedValue(input.user.email.trim().toLowerCase());
  const trimmedName = input.user.name?.trim() ?? '';
  const nameSeal = trimmedName ? sealRestrictedValue(trimmedName) : null;
  if (!emailSeal || (trimmedName && !nameSeal)) {
    return { ok: false, code: 'RETENTION_KEY_MISSING' };
  }

  const succeededKeyByOrder = new Map<string, string>();
  for (const attempt of input.attempts) {
    if (attempt.status === 'SUCCEEDED' && attempt.orderId && attempt.tossPaymentKey) {
      succeededKeyByOrder.set(attempt.orderId, attempt.tossPaymentKey);
    }
  }

  const childUntil = new Map<string, Date>();
  const cancellations = input.cancellations.map((row) => {
    const retainUntil = addUtcYears(row.completedAt ?? row.createdAt, COMMERCE_PAYMENT_RETENTION_YEARS);
    childUntil.set(row.paymentId, later(retainUntil, childUntil.get(row.paymentId)));
    return { id: row.id, retainUntil };
  });
  const refunds = input.refunds.map((row) => {
    const basis = row.processedAt ?? row.createdAt;
    const retainUntil = addUtcYears(basis, COMMERCE_PAYMENT_RETENTION_YEARS);
    const disputeTextRetainUntil = addUtcYears(basis, COMMERCE_DISPUTE_RETENTION_YEARS);
    if (row.paymentId) childUntil.set(row.paymentId, later(retainUntil, childUntil.get(row.paymentId)));
    return { id: row.id, retainUntil, disputeTextRetainUntil };
  });
  const payments = input.payments.map((row) => ({
    id: row.id,
    tossPaymentKey: row.tossPaymentKey ?? (row.tossOrderId ? succeededKeyByOrder.get(row.tossOrderId) ?? null : null),
    retainUntil: later(addUtcYears(row.createdAt, COMMERCE_PAYMENT_RETENTION_YEARS), childUntil.get(row.id)),
  }));

  const contracts: CommerceContractSnapshot[] = input.subscriptions.map((sub) => {
    const basis = later(later(sub.createdAt, sub.currentPeriodEnd), now);
    return {
      sourceId: sub.id,
      provider: sub.paymentProvider,
      plan: null,
      status: sub.status,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      periodStart: sub.currentPeriodStart,
      periodEnd: sub.currentPeriodEnd,
      externalSubscriptionId: sub.stripeSubscriptionId || null,
      contractedAt: sub.createdAt,
      retainUntil: addUtcYears(basis, COMMERCE_PAYMENT_RETENTION_YEARS),
    };
  });
  const accountBasis = later(later(input.user.createdAt, input.user.nextBillingDate), now);
  contracts.push({
    sourceId: `account:${input.user.id}`,
    provider: input.payments.find((row) => row.paymentProvider)?.paymentProvider ?? input.subscriptions[0]?.paymentProvider ?? null,
    plan: input.user.plan,
    status: input.user.subscriptionStatus,
    cancelAtPeriodEnd: input.user.cancelAtPeriodEnd,
    periodStart: null,
    periodEnd: input.user.nextBillingDate,
    externalSubscriptionId: null,
    contractedAt: input.user.createdAt,
    retainUntil: addUtcYears(accountBasis, COMMERCE_PAYMENT_RETENTION_YEARS),
  });

  const retainUntil = [accountBasis, ...payments.map((row) => row.retainUntil), ...cancellations.map((row) => row.retainUntil), ...refunds.map((row) => row.retainUntil), ...contracts.map((row) => row.retainUntil)].reduce((max, date) => later(max, date));

  return {
    ok: true,
    retain: true,
    subjectKey: commerceSubjectKey(input.user.id),
    emailSeal,
    nameSeal,
    withdrawnAt: input.user.deletedAt,
    purgedAt: now,
    retainUntil,
    payments,
    cancellations,
    refunds,
    contracts,
  };
}

export async function applyCommerceRetention(
  tx: Prisma.TransactionClient,
  userId: string,
  plan: Extract<CommerceRetentionPlan, { retain: true }>,
): Promise<void> {
  const subject = await tx.commerceRetentionSubject.create({
    data: {
      subjectKey: plan.subjectKey,
      emailSeal: plan.emailSeal,
      nameSeal: plan.nameSeal,
      withdrawnAt: plan.withdrawnAt,
      purgedAt: plan.purgedAt,
      retainUntil: plan.retainUntil,
    },
    select: { id: true },
  });

  for (const row of plan.payments) {
    const updated = await tx.payment.updateMany({
      where: { id: row.id, userId },
      data: {
        userId: null,
        email: REDACTED_PAYMENT_EMAIL,
        retentionSubjectId: subject.id,
        retainUntil: row.retainUntil,
        tossPaymentKey: row.tossPaymentKey,
      },
    });
    if (updated.count !== 1) {
      throw new Error('결제 원장을 보존 대상으로 옮기지 못했습니다.');
    }
  }
  for (const row of plan.cancellations) {
    const updated = await tx.paymentCancellation.updateMany({
      where: { id: row.id, userId },
      data: {
        userId: null,
        retentionSubjectId: subject.id,
        retainUntil: row.retainUntil,
      },
    });
    if (updated.count !== 1) {
      throw new Error('결제 취소 원장을 보존 대상으로 옮기지 못했습니다.');
    }
  }
  for (const row of plan.refunds) {
    const updated = await tx.refundRequest.updateMany({
      where: { id: row.id, userId },
      data: {
        userId: null,
        retentionSubjectId: subject.id,
        retainUntil: row.retainUntil,
        disputeTextRetainUntil: row.disputeTextRetainUntil,
        bankName: null,
        accountNumber: null,
        accountHolder: null,
      },
    });
    if (updated.count !== 1) {
      throw new Error('환불 신청 기록을 보존 대상으로 옮기지 못했습니다.');
    }
  }
  if (plan.contracts.length > 0) {
    await tx.commerceContractRecord.createMany({
      data: plan.contracts.map((row) => ({
        retentionSubjectId: subject.id,
        sourceId: row.sourceId,
        provider: row.provider,
        plan: row.plan,
        status: row.status,
        cancelAtPeriodEnd: row.cancelAtPeriodEnd,
        periodStart: row.periodStart,
        periodEnd: row.periodEnd,
        externalSubscriptionId: row.externalSubscriptionId,
        contractedAt: row.contractedAt,
        retainUntil: row.retainUntil,
      })),
    });
  }
}

export async function purgeExpiredCommerceRecords(now = new Date()): Promise<{
  disputeTexts: number;
  cancellations: number;
  refunds: number;
  payments: number;
  contracts: number;
  subjects: number;
}> {
  const disputeRows = await prisma.refundRequest.findMany({
    where: { userId: null, disputeTextRetainUntil: { lte: now } },
    select: {
      id: true,
      userId: true,
      disputeTextRetainUntil: true,
      customerReason: true,
      reason: true,
      bankName: true,
      accountNumber: true,
      accountHolder: true,
    },
  });
  const disputeIds = disputeRows.filter((row) => disputeTextReadyToClear(row, now)).map((row) => row.id);
  const disputeTexts = disputeIds.length
    ? (
        await prisma.refundRequest.updateMany({
          where: { id: { in: disputeIds }, userId: null },
          data: {
            customerReason: null,
            reason: null,
            bankName: null,
            accountNumber: null,
            accountHolder: null,
          },
        })
      ).count
    : 0;

  const cancellationRows = await prisma.paymentCancellation.findMany({
    where: { userId: null, retainUntil: { lte: now } },
    select: { id: true, userId: true, retainUntil: true },
  });
  const cancellationIds = cancellationRows.filter((row) => detachedLedgerExpired(row, now)).map((row) => row.id);
  const cancellations = cancellationIds.length
    ? (await prisma.paymentCancellation.deleteMany({ where: { id: { in: cancellationIds }, userId: null } })).count
    : 0;

  const refundRows = await prisma.refundRequest.findMany({
    where: { userId: null, retainUntil: { lte: now } },
    select: { id: true, userId: true, retainUntil: true },
  });
  const refundIds = refundRows.filter((row) => detachedLedgerExpired(row, now)).map((row) => row.id);
  const refunds = refundIds.length
    ? (await prisma.refundRequest.deleteMany({ where: { id: { in: refundIds }, userId: null } })).count
    : 0;

  const paymentRows = await prisma.payment.findMany({
    where: { userId: null, retainUntil: { lte: now } },
    select: { id: true, userId: true, retainUntil: true },
  });
  let payments = 0;
  for (const row of paymentRows) {
    if (!detachedLedgerExpired(row, now)) continue;
    const [cancelLeft, refundLeft] = await Promise.all([
      prisma.paymentCancellation.count({ where: { paymentId: row.id } }),
      prisma.refundRequest.count({ where: { paymentId: row.id } }),
    ]);
    if (cancelLeft > 0 || refundLeft > 0) continue;
    const removed = await prisma.payment.deleteMany({ where: { id: row.id, userId: null } });
    payments += removed.count;
  }

  const contracts = (
    await prisma.commerceContractRecord.deleteMany({
      where: { retainUntil: { lte: now } },
    })
  ).count;

  const subjects = await prisma.commerceRetentionSubject.findMany({
    where: { retainUntil: { lte: now } },
    select: { id: true },
  });
  let removedSubjects = 0;
  for (const subject of subjects) {
    const [paymentLeft, cancelLeft, refundLeft, contractLeft] = await Promise.all([
      prisma.payment.count({ where: { retentionSubjectId: subject.id } }),
      prisma.paymentCancellation.count({ where: { retentionSubjectId: subject.id } }),
      prisma.refundRequest.count({ where: { retentionSubjectId: subject.id } }),
      prisma.commerceContractRecord.count({ where: { retentionSubjectId: subject.id } }),
    ]);
    if (paymentLeft + cancelLeft + refundLeft + contractLeft > 0) continue;
    await prisma.commerceRetentionSubject.delete({ where: { id: subject.id } });
    removedSubjects += 1;
  }

  return {
    disputeTexts,
    cancellations,
    refunds,
    payments,
    contracts,
    subjects: removedSubjects,
  };
}
