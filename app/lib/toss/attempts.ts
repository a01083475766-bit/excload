import { createHash, randomUUID } from 'crypto';
import { prisma } from '@/app/lib/prisma';
import { sanitizePaymentText } from '@/app/lib/toss/payment-guards';
import type { PaymentFailureClass } from '@/app/lib/toss/failure-class';

const REUSE_MS = 15 * 24 * 60 * 60 * 1000;
const ACTIVE_CHARGE_STATUSES = ['PENDING', 'PROCESSING', 'NEEDS_REVIEW', 'SUCCEEDED'] as const;

export type AttemptType = 'CARD_REGISTER' | 'INITIAL_CHARGE' | 'RENEWAL' | 'MANUAL_RETRY';

export function hashAuthKey(authKey: string) {
  return createHash('sha256').update(authKey, 'utf8').digest('hex');
}

export function buildBillingCycleKey(input: {
  userId: string;
  purpose: 'initial' | 'renew';
  plan: string;
  nextBillingDate: Date | null;
}) {
  if (input.purpose === 'initial') return `initial:${input.userId}:${input.plan}`;
  const due = input.nextBillingDate ? input.nextBillingDate.toISOString() : 'unscheduled';
  return `renew:${input.userId}:${due}`;
}

export function cardWidgetEventStatus(code: string): 'CANCELED' | 'FAILED' {
  if (code === 'USER_CANCEL' || code === 'PAY_PROCESS_CANCELED') return 'CANCELED';
  return 'FAILED';
}

export class CardAttemptAlreadyExistsError extends Error {
  readonly attempt: NonNullable<Awaited<ReturnType<typeof findCardAttemptByAuthKey>>>;

  constructor(attempt: NonNullable<Awaited<ReturnType<typeof findCardAttemptByAuthKey>>>) {
    super('CARD_ATTEMPT_EXISTS');
    this.name = 'CardAttemptAlreadyExistsError';
    this.attempt = attempt;
  }
}

export async function findCardAttemptByAuthKey(userId: string, authKey: string) {
  return prisma.paymentAttempt.findFirst({
    where: {
      userId,
      attemptType: 'CARD_REGISTER',
      authKeyHash: hashAuthKey(authKey),
    },
    orderBy: { createdAt: 'desc' },
  });
}

export async function createCardAttempt(input: {
  userId: string;
  authKey?: string;
  plan?: string | null;
  status?: string;
  errorCode?: string;
  errorMessage?: string;
  failureClass?: PaymentFailureClass | null;
}) {
  const authKeyHash = input.authKey ? hashAuthKey(input.authKey) : null;
  try {
    return await prisma.paymentAttempt.create({
      data: {
        userId: input.userId,
        attemptType: 'CARD_REGISTER',
        plan: input.plan || null,
        authKeyHash,
        idempotencyKey: authKeyHash ? `card:${authKeyHash}` : randomUUID(),
        stage: 'CREATED',
        status: input.status || 'PENDING',
        errorCode: input.errorCode || null,
        errorMessage: input.errorMessage ? sanitizePaymentText(input.errorMessage) : null,
        failureClass: input.failureClass || null,
      },
    });
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (code === 'P2002' && input.authKey) {
      const existing = await findCardAttemptByAuthKey(input.userId, input.authKey);
      if (existing) throw new CardAttemptAlreadyExistsError(existing);
    }
    throw error;
  }
}

export async function reserveChargeAttempt(input: {
  userId: string;
  attemptType: AttemptType;
  plan: string;
  resultingPlan: string;
  amount: number;
  billingCycleKey: string;
  scheduledNextPointDate: Date;
  scheduledNextBillingDate: Date;
}) {
  const existing = await prisma.paymentAttempt.findFirst({
    where: {
      billingCycleKey: input.billingCycleKey,
      status: { in: [...ACTIVE_CHARGE_STATUSES] },
    },
    orderBy: { createdAt: 'desc' },
  });
  if (existing?.status === 'SUCCEEDED' && input.attemptType === 'INITIAL_CHARGE') {
    const current = await prisma.user.findUnique({
      where: { id: input.userId },
      select: { plan: true },
    });
    if (current?.plan === 'PRO' || current?.plan === 'YEARLY') {
      return { kind: 'succeeded' as const, attempt: existing };
    }
    // 해지 후 재구독만 새 주문이다. 유료 상태가 남아 있으면 같은 성공 건을 다시 반환한다.
    await prisma.paymentAttempt.updateMany({
      where: { id: existing.id, status: 'SUCCEEDED', billingCycleKey: input.billingCycleKey },
      data: { billingCycleKey: null },
    });
  } else if (existing) {
    if (existing.status === 'SUCCEEDED') return { kind: 'succeeded' as const, attempt: existing };
    const createdAt = existing.createdAt instanceof Date ? existing.createdAt.getTime() : Date.now();
    const age = Date.now() - createdAt;
    if (existing.status === 'NEEDS_REVIEW' && age > REUSE_MS) {
      return { kind: 'expired' as const, attempt: existing };
    }
    return { kind: 'reuse' as const, attempt: existing };
  }

  const orderId = `toss_${input.userId}_${randomUUID()}`;
  try {
    const attempt = await prisma.paymentAttempt.create({
      data: {
        userId: input.userId,
        attemptType: input.attemptType,
        plan: input.plan,
        resultingPlan: input.resultingPlan,
        amount: input.amount,
        orderId,
        idempotencyKey: randomUUID(),
        billingCycleKey: input.billingCycleKey,
        scheduledNextPointDate: input.scheduledNextPointDate,
        scheduledNextBillingDate: input.scheduledNextBillingDate,
        stage: 'CREATED',
        status: 'PENDING',
      },
    });
    return { kind: 'created' as const, attempt };
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (code !== 'P2002') throw error;
    const winner = await prisma.paymentAttempt.findFirst({
      where: { billingCycleKey: input.billingCycleKey },
      orderBy: { createdAt: 'desc' },
    });
    if (!winner) throw error;
    if (winner.status === 'SUCCEEDED') return { kind: 'succeeded' as const, attempt: winner };
    return { kind: 'reuse' as const, attempt: winner };
  }
}

export async function markAttempt(
  id: string,
  data: {
    status?: string;
    stage?: string;
    errorCode?: string | null;
    errorMessage?: string | null;
    failureClass?: PaymentFailureClass | null;
    tossPaymentKey?: string | null;
    reconcile?: boolean;
  }
) {
  return prisma.paymentAttempt.update({
    where: { id },
    data: {
      status: data.status,
      stage: data.stage,
      errorCode: data.errorCode,
      errorMessage: data.errorMessage ? sanitizePaymentText(data.errorMessage) : data.errorMessage,
      failureClass: data.failureClass,
      tossPaymentKey: data.tossPaymentKey,
      ...(data.status === 'FAILED' || data.status === 'CANCELED' ? { billingCycleKey: null } : {}),
      ...(data.reconcile
        ? { reconcileCount: { increment: 1 }, lastReconcileAt: new Date(), stage: 'RECONCILE' }
        : {}),
    },
  });
}
