/**
 * 토스 빌링키 결제 승인 + DB 반영.
 * 시크릿 키는 프록시만 가진다. 프록시 실패 시 토스로 직접 호출하지 않는다.
 */
import { addOneMonthKeepingDay } from '@/app/lib/add-one-month-keeping-day';
import { prisma } from '@/app/lib/prisma';
import { nextFutureMonthlyDate, YEARLY_MONTHLY_USAGE_RESET_REASON } from '@/app/lib/subscription/paid-usage-reset';
import {
  addBillingPeriod,
  getPlanAmount,
  getPlanOrderName,
  isPaidDbPlan,
  resolveEffectivePlanAtRenewal,
  type PaidDbPlan,
  PAID_MONTHLY_POINTS,
} from '@/app/lib/subscription/plan-change';
import {
  paymentFailureClearData,
  recordPaymentFailure,
} from '@/app/lib/subscription/payment-failure';
import { notifyPaymentAlert } from '@/app/lib/toss/alerts';
import { buildBillingCycleKey, markAttempt, reserveChargeAttempt } from '@/app/lib/toss/attempts';
import { classifyTossFailure, isIpBlock, isSecretAuthError } from '@/app/lib/toss/failure-class';
import { readStoredBillingKey, sealBillingKey } from '@/app/lib/toss/billing-key-secret';
import { hasOpenRefundRequest } from '@/app/lib/toss/execute-refund';
import { customerMessageForCharge, PAYMENT_SYSTEM_MESSAGE } from '@/app/lib/toss/messages';
import { invokeTossProxy, type TossProxyResult } from '@/app/lib/toss/proxy-client';

export type TossBillingChargeResult =
  | { ok: true; paymentKey: string; orderId: string; plan: PaidDbPlan; amount: number }
  | {
      ok: false;
      error: string;
      code?: string;
      httpStatus?: number;
      uncertain?: boolean;
    };

type AttemptRow = {
  id: string;
  orderId: string | null;
  idempotencyKey: string | null;
  plan: string | null;
  resultingPlan: string | null;
  amount: number | null;
  scheduledNextPointDate: Date | null;
  scheduledNextBillingDate: Date | null;
  reconcileCount: number;
  tossPaymentKey: string | null;
  userId: string;
};

async function commitCharge(input: {
  userId: string;
  email: string;
  plan: PaidDbPlan;
  resultingPlan: PaidDbPlan;
  amount: number;
  paymentKey: string;
  orderId: string;
  isRenewal: boolean;
  nextPointDate: Date;
  nextBillingDate: Date;
  clearPending: boolean;
}) {
  const existing = await prisma.payment.findUnique({ where: { tossOrderId: input.orderId } });
  if (existing) return { alreadyCommitted: true as const };

  try {
    await prisma.$transaction(async (tx) => {
      const duplicate = await tx.payment.findUnique({ where: { tossOrderId: input.orderId } });
      if (duplicate) return;
      const fresh = await tx.user.findUnique({
        where: { id: input.userId },
        select: { points: true, nextPointDate: true },
      });
      if (!fresh) throw new Error('user missing');
      const now = new Date();
      const yearlyRenewal = input.isRenewal && input.resultingPlan === 'YEARLY';
      const resetDue = !fresh.nextPointDate || fresh.nextPointDate.getTime() <= now.getTime();
      const pointsDelta = PAID_MONTHLY_POINTS - fresh.points;
      await tx.payment.create({
        data: {
          userId: input.userId,
          email: input.email,
          plan: input.plan,
          amount: input.amount,
          currency: 'KRW',
          paymentProvider: 'TOSS',
          tossPaymentKey: input.paymentKey,
          tossOrderId: input.orderId,
        },
      });
      await tx.user.update({
        where: { id: input.userId },
        data: {
          plan: input.resultingPlan,
          nextBillingDate: input.nextBillingDate,
          tossChargeCooldownUntil: null,
          ...paymentFailureClearData(),
          ...(input.clearPending ? { pendingPlan: null, pendingPlanApplyAt: null } : {}),
          ...(yearlyRenewal
            ? {}
            : { points: PAID_MONTHLY_POINTS, nextPointDate: input.nextPointDate }),
        },
      });
      if (yearlyRenewal && resetDue) {
        const claimed = await tx.user.updateMany({
          where: {
            id: input.userId,
            OR: [{ nextPointDate: null }, { nextPointDate: { lte: now } }],
          },
          data: {
            points: PAID_MONTHLY_POINTS,
            nextPointDate: fresh.nextPointDate
              ? nextFutureMonthlyDate(fresh.nextPointDate, now)
              : input.nextPointDate,
          },
        });
        if (claimed.count > 0 && pointsDelta !== 0) {
          await tx.pointHistory.create({
            data: {
              userId: input.userId,
              change: pointsDelta,
              reason: YEARLY_MONTHLY_USAGE_RESET_REASON,
            },
          });
        }
      } else if (!yearlyRenewal && pointsDelta !== 0) {
        await tx.pointHistory.create({
          data: {
            userId: input.userId,
            change: pointsDelta,
            reason: input.isRenewal ? 'TOSS_RENEWAL_RESET' : 'TOSS_PAYMENT_RESET',
          },
        });
      }
    });
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (code === 'P2002') return { alreadyCommitted: true as const };
    throw error;
  }
  return { alreadyCommitted: false as const };
}

function amountsMatch(expected: number, actual: number | null) {
  return actual === expected;
}

async function lookupAndMaybeCommit(input: {
  attempt: AttemptRow;
  userId: string;
  email: string;
  isRenewal: boolean;
  clearPending: boolean;
}): Promise<TossBillingChargeResult | null> {
  if (!input.attempt.orderId || !input.attempt.amount || !input.attempt.resultingPlan) return null;
  const looked = await invokeTossProxy('lookup', { orderId: input.attempt.orderId });
  await markAttempt(input.attempt.id, { reconcile: true, stage: 'RECONCILE' });
  if (!looked.ok && looked.code === 'NOT_FOUND_PAYMENT') return null;
  if (!looked.ok && looked.uncertain) return null;
  if (looked.status !== 'DONE' || !looked.paymentKey) return null;
  if (!amountsMatch(input.attempt.amount, looked.totalAmount)) {
    await markAttempt(input.attempt.id, {
      status: 'NEEDS_REVIEW',
      stage: 'RECONCILE',
      errorCode: 'PAYMENT_MISMATCH',
      errorMessage: '조회 금액이 시도 금액과 다릅니다.',
      failureClass: 'system',
      tossPaymentKey: looked.paymentKey,
    });
    void notifyPaymentAlert({
      alertKey: `mismatch:${input.attempt.orderId}`,
      subject: '결제 결과 불일치',
      lines: [
        `시도 ${input.attempt.id}`,
        `주문 ${input.attempt.orderId}`,
        `기대금액 ${input.attempt.amount}`,
        `조회금액 ${looked.totalAmount ?? '-'}`,
      ],
    });
    return {
      ok: false,
      error: customerMessageForCharge({ uncertain: true }),
      code: 'PAYMENT_MISMATCH',
      httpStatus: 409,
      uncertain: true,
    };
  }
  const plan = input.attempt.plan as PaidDbPlan;
  const resulting = input.attempt.resultingPlan as PaidDbPlan;
  try {
    await commitCharge({
      userId: input.userId,
      email: input.email,
      plan,
      resultingPlan: resulting,
      amount: input.attempt.amount,
      paymentKey: looked.paymentKey,
      orderId: input.attempt.orderId,
      isRenewal: input.isRenewal,
      nextPointDate: input.attempt.scheduledNextPointDate ?? new Date(),
      nextBillingDate: input.attempt.scheduledNextBillingDate ?? input.attempt.scheduledNextPointDate ?? new Date(),
      clearPending: input.clearPending,
    });
  } catch {
    await markAttempt(input.attempt.id, {
      status: 'NEEDS_REVIEW',
      stage: 'DB_COMMIT',
      errorCode: 'DB_COMMIT_FAILED',
      failureClass: 'system',
      tossPaymentKey: looked.paymentKey,
    });
    void notifyPaymentAlert({
      alertKey: `db-commit:${input.attempt.id}`,
      subject: '승인 성공 후 DB 저장 실패',
      lines: [`시도 ${input.attempt.id}`, `주문 ${input.attempt.orderId}`],
    });
    return {
      ok: false,
      error: customerMessageForCharge({ uncertain: true }),
      code: 'DB_COMMIT_FAILED',
      httpStatus: 500,
      uncertain: true,
    };
  }
  await markAttempt(input.attempt.id, {
    status: 'SUCCEEDED',
    stage: 'DONE',
    errorCode: null,
    errorMessage: null,
    failureClass: null,
    tossPaymentKey: looked.paymentKey,
  });
  return {
    ok: true,
    paymentKey: looked.paymentKey,
    orderId: input.attempt.orderId,
    plan: resulting,
    amount: input.attempt.amount,
  };
}

async function finishFromToss(input: {
  attempt: AttemptRow;
  result: TossProxyResult;
  userId: string;
  email: string;
  isRenewal: boolean;
  clearPending: boolean;
}): Promise<TossBillingChargeResult> {
  const orderId = input.attempt.orderId || '';
  const amount = input.attempt.amount || 0;
  const resulting = (input.attempt.resultingPlan || input.attempt.plan) as PaidDbPlan;
  if (input.result.ok && input.result.status === 'DONE' && input.result.paymentKey) {
    if (!amountsMatch(amount, input.result.totalAmount)) {
      await markAttempt(input.attempt.id, {
        status: 'NEEDS_REVIEW',
        errorCode: 'PAYMENT_MISMATCH',
        errorMessage: '승인 금액이 요청 금액과 다릅니다.',
        failureClass: 'system',
        tossPaymentKey: input.result.paymentKey,
      });
      void notifyPaymentAlert({
        alertKey: `mismatch:${orderId}`,
        subject: '결제 결과 불일치',
        lines: [`시도 ${input.attempt.id}`, `주문 ${orderId}`],
      });
      return {
        ok: false,
        error: customerMessageForCharge({ uncertain: true }),
        code: 'PAYMENT_MISMATCH',
        httpStatus: 409,
        uncertain: true,
      };
    }
    try {
      await commitCharge({
        userId: input.userId,
        email: input.email,
        plan: input.attempt.plan as PaidDbPlan,
        resultingPlan: resulting,
        amount,
        paymentKey: input.result.paymentKey,
        orderId,
        isRenewal: input.isRenewal,
        nextPointDate: input.attempt.scheduledNextPointDate ?? new Date(),
        nextBillingDate: input.attempt.scheduledNextBillingDate ?? input.attempt.scheduledNextPointDate ?? new Date(),
        clearPending: input.clearPending,
      });
    } catch {
      await markAttempt(input.attempt.id, {
        status: 'NEEDS_REVIEW',
        stage: 'DB_COMMIT',
        errorCode: 'DB_COMMIT_FAILED',
        failureClass: 'system',
        tossPaymentKey: input.result.paymentKey,
      });
      void notifyPaymentAlert({
        alertKey: `db-commit:${input.attempt.id}`,
        subject: '승인 성공 후 DB 저장 실패',
        lines: [`시도 ${input.attempt.id}`, `주문 ${orderId}`],
      });
      return {
        ok: false,
        error: customerMessageForCharge({ uncertain: true }),
        code: 'DB_COMMIT_FAILED',
        httpStatus: 500,
        uncertain: true,
      };
    }
    await markAttempt(input.attempt.id, {
      status: 'SUCCEEDED',
      stage: 'DONE',
      tossPaymentKey: input.result.paymentKey,
      errorCode: null,
      errorMessage: null,
    });
    return { ok: true, paymentKey: input.result.paymentKey, orderId, plan: resulting, amount };
  }

  const failureClass = classifyTossFailure(input.result.code, input.result.message);
  if (input.result.uncertain) {
    const recovered = await lookupAndMaybeCommit({
      attempt: input.attempt,
      userId: input.userId,
      email: input.email,
      isRenewal: input.isRenewal,
      clearPending: input.clearPending,
    });
    if (recovered) return recovered;
  }

  await markAttempt(input.attempt.id, {
    status: input.result.uncertain ? 'NEEDS_REVIEW' : 'FAILED',
    stage: 'TOSS',
    errorCode: input.result.code || 'TOSS_CHARGE_FAILED',
    errorMessage: input.result.message,
    failureClass,
  });
  await alertForChargeFailure(input.result.code, input.attempt.id, orderId, input.isRenewal, failureClass);
  if (input.isRenewal && !input.result.uncertain) {
    await recordPaymentFailure(
      input.userId,
      input.result.message || (failureClass === 'system' ? '결제 시스템 장애' : '결제 승인 실패'),
      input.result.code,
      failureClass
    );
  }
  return {
    ok: false,
    error: customerMessageForCharge({
      uncertain: input.result.uncertain,
      failureClass,
    }),
    code: input.result.code,
    httpStatus: input.result.uncertain ? 409 : input.result.httpStatus || 400,
    uncertain: input.result.uncertain,
  };
}

async function alertForChargeFailure(
  code: string,
  attemptId: string,
  orderId: string,
  isRenewal: boolean,
  failureClass: 'customer' | 'system'
) {
  const lines = [`시도 ${attemptId}`, orderId ? `주문 ${orderId}` : '', code ? `코드 ${code}` : ''].filter(Boolean);
  if (isIpBlock(code)) {
    void notifyPaymentAlert({ alertKey: 'system:API_KEY_ACCESS_DENIED', subject: '토스 API IP 차단', lines });
    return;
  }
  if (isSecretAuthError(code)) {
    void notifyPaymentAlert({ alertKey: `system:${code}`, subject: '시크릿 키 인증 오류', lines });
    return;
  }
  if (code.startsWith('PROXY_') || code === 'LIVE_PAYMENTS_DISABLED') {
    void notifyPaymentAlert({ alertKey: `system:${code}`, subject: '결제 프록시 연결 장애', lines });
    return;
  }
  if (failureClass === 'system') {
    void notifyPaymentAlert({ alertKey: `system:${code || 'unknown'}`, subject: '결제 승인 실패', lines });
    return;
  }
  if (isRenewal && failureClass === 'customer') {
    void notifyPaymentAlert({
      alertKey: `renewal-decline:${orderId || attemptId}`,
      subject: '정기결제 승인 실패',
      lines,
    });
  }
}

export async function executeTossBillingCharge(params: {
  userId: string;
  planType?: PaidDbPlan;
  isRenewal?: boolean;
  attemptType?: 'INITIAL_CHARGE' | 'RENEWAL' | 'MANUAL_RETRY';
}): Promise<TossBillingChargeResult> {
  const user = await prisma.user.findUnique({
    where: { id: params.userId },
    select: {
      id: true,
      email: true,
      name: true,
      plan: true,
      points: true,
      tossBillingKey: true,
      pendingPlan: true,
      pendingPlanApplyAt: true,
      cancelAtPeriodEnd: true,
      subscriptionStatus: true,
      nextPointDate: true,
      nextBillingDate: true,
    },
  });
  if (!user) return { ok: false, error: '사용자를 찾을 수 없습니다.', httpStatus: 404 };
  if (!user.tossBillingKey) {
    return { ok: false, error: 'billingKey 없음', code: 'BILLING_KEY_MISSING', httpStatus: 400 };
  }
  const storedKey = readStoredBillingKey(user.tossBillingKey);
  if (!storedKey.ok) {
    await recordPaymentFailure(user.id, '빌링키를 열 수 없습니다.', storedKey.code, 'system');
    void notifyPaymentAlert({
      alertKey: `system:${storedKey.code}`,
      subject: '빌링키 복호화 실패',
      lines: [`회원 ${user.id}`, `코드 ${storedKey.code}`],
    });
    return {
      ok: false,
      error: PAYMENT_SYSTEM_MESSAGE,
      code: storedKey.code,
      httpStatus: 500,
    };
  }
  if (await hasOpenRefundRequest(user.id)) {
    return {
      ok: false,
      error: '환불 접수 중에는 결제할 수 없습니다.',
      code: 'REFUND_IN_PROGRESS',
      httpStatus: 409,
    };
  }
  let billingKey = storedKey.billingKey;
  if (storedKey.legacy) {
    const sealed = sealBillingKey(billingKey);
    if (!sealed) {
      await recordPaymentFailure(user.id, '빌링키 암호화 키가 없습니다.', 'BILLING_KEY_KEY_MISSING', 'system');
      return {
        ok: false,
        error: PAYMENT_SYSTEM_MESSAGE,
        code: 'BILLING_KEY_KEY_MISSING',
        httpStatus: 500,
      };
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { tossBillingKey: sealed },
    });
  }

  if (params.isRenewal) {
    if (!isPaidDbPlan(user.plan)) {
      return { ok: false, error: '갱신 대상이 아닌 플랜입니다.', httpStatus: 400 };
    }
    if (user.subscriptionStatus === 'canceled') {
      return { ok: false, error: '구독이 종료되었습니다. 새로 구독해 주세요.', code: 'SUBSCRIPTION_CANCELED', httpStatus: 400 };
    }
    if (user.cancelAtPeriodEnd) {
      return { ok: false, error: '해지 예약된 구독입니다.', code: 'CANCEL_SCHEDULED', httpStatus: 400 };
    }
    if (!user.nextBillingDate || user.nextBillingDate.getTime() > Date.now()) {
      return { ok: false, error: '다음 결제일 전입니다.', code: 'RENEWAL_NOT_DUE', httpStatus: 409 };
    }
    const paid = await prisma.payment.findFirst({
      where: { userId: user.id, paymentProvider: 'TOSS', amount: { gt: 0 } },
      select: { id: true },
    });
    if (!paid) {
      return { ok: false, error: '최초 결제가 없는 회원입니다.', code: 'NO_COMPLETED_PAYMENT', httpStatus: 400 };
    }
  } else if (params.planType) {
    if (user.plan === 'PRO' || user.plan === 'YEARLY') {
      return {
        ok: false,
        error: '이미 이용 중인 구독입니다. 플랜 변경은 예약 기능을 이용해 주세요.',
        code: 'ALREADY_SUBSCRIBED',
        httpStatus: 400,
      };
    }
  } else {
    return { ok: false, error: 'planType이 필요합니다.', httpStatus: 400 };
  }

  const now = new Date();
  let chargePlan: PaidDbPlan;
  let nextUserPlan: PaidDbPlan;
  let clearPending = false;
  if (params.isRenewal && isPaidDbPlan(user.plan)) {
    const resolved = resolveEffectivePlanAtRenewal(user.plan, user.pendingPlan, user.pendingPlanApplyAt, now);
    chargePlan = resolved.chargePlan;
    nextUserPlan = resolved.nextUserPlan;
    clearPending = resolved.clearPending;
  } else {
    chargePlan = params.planType!;
    nextUserPlan = params.planType!;
  }

  const amount = getPlanAmount(chargePlan);
  if (chargePlan === 'YEARLY' && amount !== 40000) {
    return { ok: false, error: '연간 결제 금액이 올바르지 않습니다.', code: 'AMOUNT_MISMATCH', httpStatus: 500 };
  }
  if (chargePlan === 'PRO' && amount !== 4000) {
    return { ok: false, error: '월간 결제 금액이 올바르지 않습니다.', code: 'AMOUNT_MISMATCH', httpStatus: 500 };
  }
  const attemptType = params.attemptType || (params.isRenewal ? 'RENEWAL' : 'INITIAL_CHARGE');
  const nextBillingDate = addBillingPeriod(now, chargePlan);
  const nextPointDate = addOneMonthKeepingDay(now);
  const cycleKey = buildBillingCycleKey({
    userId: user.id,
    purpose: params.isRenewal ? 'renew' : 'initial',
    plan: chargePlan,
    nextBillingDate: params.isRenewal ? user.nextBillingDate : null,
  });
  let reserved = await reserveChargeAttempt({
    userId: user.id,
    attemptType,
    plan: chargePlan,
    resultingPlan: nextUserPlan,
    amount,
    billingCycleKey: cycleKey,
    scheduledNextPointDate: nextPointDate,
    scheduledNextBillingDate: nextBillingDate,
  });
  if (reserved.kind === 'expired') {
    const looked = reserved.attempt.orderId
      ? await invokeTossProxy('lookup', { orderId: reserved.attempt.orderId })
      : null;
    if (looked?.status === 'DONE' && looked.paymentKey) {
      const recovered = await lookupAndMaybeCommit({
        attempt: reserved.attempt,
        userId: user.id,
        email: user.email,
        isRenewal: Boolean(params.isRenewal),
        clearPending,
      });
      if (recovered) return recovered;
      return {
        ok: false,
        error: customerMessageForCharge({ uncertain: true }),
        code: 'PAYMENT_RESULT_UNKNOWN',
        httpStatus: 409,
        uncertain: true,
      };
    }
    const confirmedAbsent = Boolean(looked && !looked.ok && looked.code === 'NOT_FOUND_PAYMENT' && !looked.uncertain);
    if (!confirmedAbsent) {
      return {
        ok: false,
        error: customerMessageForCharge({ uncertain: true }),
        code: 'IDEMPOTENCY_EXPIRED',
        httpStatus: 409,
        uncertain: true,
      };
    }
    await prisma.paymentAttempt.updateMany({
      where: { id: reserved.attempt.id, status: 'NEEDS_REVIEW', billingCycleKey: cycleKey },
      data: {
        billingCycleKey: null,
        status: 'FAILED',
        errorCode: 'IDEMPOTENCY_EXPIRED',
        failureClass: 'system',
      },
    });
    reserved = await reserveChargeAttempt({
      userId: user.id,
      attemptType,
      plan: chargePlan,
      resultingPlan: nextUserPlan,
      amount,
      billingCycleKey: cycleKey,
      scheduledNextPointDate: nextPointDate,
      scheduledNextBillingDate: nextBillingDate,
    });
  }
  if (reserved.kind === 'succeeded') {
    return {
      ok: true,
      paymentKey: reserved.attempt.tossPaymentKey || '',
      orderId: reserved.attempt.orderId || '',
      plan: nextUserPlan,
      amount: reserved.attempt.amount || amount,
    };
  }
  if (reserved.kind === 'expired') {
    return {
      ok: false,
      error: customerMessageForCharge({ uncertain: true }),
      code: 'IDEMPOTENCY_EXPIRED',
      httpStatus: 409,
      uncertain: true,
    };
  }
  const attempt = reserved.attempt;

  if (reserved.kind === 'reuse') {
    const recovered = await lookupAndMaybeCommit({
      attempt,
      userId: user.id,
      email: user.email,
      isRenewal: Boolean(params.isRenewal),
      clearPending,
    });
    if (recovered?.ok || recovered?.uncertain) return recovered;
    if ((attempt.reconcileCount || 0) >= 1 && attempt.status === 'NEEDS_REVIEW') {
      return {
        ok: false,
        error: customerMessageForCharge({ uncertain: true }),
        code: 'PAYMENT_RESULT_UNKNOWN',
        httpStatus: 409,
        uncertain: true,
      };
    }
  }

  if (!attempt.orderId || !attempt.idempotencyKey) {
    return { ok: false, error: customerMessageForCharge({ uncertain: true, failureClass: 'system' }), code: 'ATTEMPT_INVALID', httpStatus: 500, uncertain: true };
  }

  await markAttempt(attempt.id, { status: 'PROCESSING', stage: 'PROXY' });
  const result = await invokeTossProxy('charge', {
    billingKey,
    customerKey: user.id,
    amount,
    orderId: attempt.orderId,
    orderName: getPlanOrderName(chargePlan),
    customerEmail: user.email,
    customerName: user.name || user.email.split('@')[0],
    idempotencyKey: attempt.idempotencyKey,
  });

  if (result.uncertain) {
    const recovered = await lookupAndMaybeCommit({
      attempt: { ...attempt, amount, resultingPlan: nextUserPlan, plan: chargePlan, scheduledNextPointDate: nextPointDate },
      userId: user.id,
      email: user.email,
      isRenewal: Boolean(params.isRenewal),
      clearPending,
    });
    if (recovered) return recovered;
    if (result.code === 'NOT_FOUND_PAYMENT' || result.httpStatus === 0 || result.httpStatus >= 500) {
      const retried = await invokeTossProxy('charge', {
        billingKey,
        customerKey: user.id,
        amount,
        orderId: attempt.orderId,
        orderName: getPlanOrderName(chargePlan),
        customerEmail: user.email,
        customerName: user.name || user.email.split('@')[0],
        idempotencyKey: attempt.idempotencyKey,
      });
      return finishFromToss({
        attempt: { ...attempt, amount, plan: chargePlan, resultingPlan: nextUserPlan, scheduledNextPointDate: nextPointDate, reconcileCount: (attempt.reconcileCount || 0) + 1 },
        result: retried,
        userId: user.id,
        email: user.email,
        isRenewal: Boolean(params.isRenewal),
        clearPending,
      });
    }
  }

  return finishFromToss({
    attempt: { ...attempt, amount, plan: chargePlan, resultingPlan: nextUserPlan, scheduledNextPointDate: nextPointDate },
    result,
    userId: user.id,
    email: user.email,
    isRenewal: Boolean(params.isRenewal),
    clearPending,
  });
}
