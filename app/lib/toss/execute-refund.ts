import { prisma } from '@/app/lib/prisma';
import { invokeTossProxy } from '@/app/lib/toss/proxy-client';
import { OPEN_REFUND_STATUSES, settleRefundAccess, type RefundSettlement } from '@/app/lib/toss/refund-settlement';

export type RefundExecutionResult =
  | {
      ok: true;
      cancellationId: string;
      cancelAmount: number;
      balanceAmount: number | null;
      fullRefund: boolean;
      alreadyRecorded: boolean;
    }
  | { ok: false; code: string; error: string; httpStatus: number; tossAttempted: boolean };

async function refundedAmount(paymentId: string): Promise<{ amount: number; count: number }> {
  const grouped = await prisma.paymentCancellation.aggregate({
    where: { paymentId, status: 'SUCCEEDED' },
    _sum: { cancelAmount: true },
    _count: { _all: true },
  });
  return {
    amount: grouped._sum.cancelAmount ?? 0,
    count: grouped._count._all,
  };
}

async function markSucceeded(
  cancellationId: string,
  balanceAmount: number | null,
  transactionKey: string
) {
  await prisma.paymentCancellation.update({
    where: { id: cancellationId },
    data: {
      status: 'SUCCEEDED',
      balanceAmount,
      tossTransactionKey: transactionKey || null,
      completedAt: new Date(),
      errorCode: null,
      errorMessage: null,
    },
  });
}

function isUniqueConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'P2002';
}

export async function executeTossRefund(input: {
  paymentId: string;
  refundRequestId: string;
  amount: number;
  reason: string;
  adminEmail: string;
  settlement: RefundSettlement;
  customerConsent?: boolean;
}): Promise<RefundExecutionResult> {
  const amount = Math.floor(input.amount);
  if (!input.refundRequestId) {
    return fail('REFUND_REQUEST_REQUIRED', '환불 신청이 필요합니다.', 400, false);
  }
  if (input.settlement === 'continue_keep' && input.customerConsent !== true) {
    return fail('CUSTOMER_CONSENT_REQUIRED', '정기결제를 유지하려면 고객 동의를 확인해야 합니다.', 400, false);
  }
  if (!Number.isInteger(amount) || amount < 1) {
    return fail('REFUND_AMOUNT_INVALID', '환불 금액이 올바르지 않습니다.', 400, false);
  }
  const payment = await prisma.payment.findUnique({
    where: { id: input.paymentId },
    select: {
      id: true,
      userId: true,
      amount: true,
      plan: true,
      createdAt: true,
      paymentProvider: true,
      stripeSubscriptionId: true,
      tossPaymentKey: true,
    },
  });
  if (!payment || payment.amount <= 0) {
    return fail('PAYMENT_NOT_FOUND', '취소할 결제를 찾을 수 없습니다.', 404, false);
  }
  if (!payment.userId) {
    return fail('ACCOUNT_RETIRED', '탈퇴하여 분리 보관된 결제는 취소할 수 없습니다.', 409, false);
  }
  const accessPayment = { ...payment, userId: payment.userId };
  if (payment.paymentProvider !== 'TOSS' || !payment.tossPaymentKey) {
    return fail('NOT_TOSS_PAYMENT', '토스 카드 결제만 이 경로로 취소할 수 있습니다.', 400, false);
  }

  const already = await refundedAmount(payment.id);
  const remaining = payment.amount - already.amount;
  if (amount > remaining) {
    return fail('CANCEL_EXCEEDS_BALANCE', '남은 취소 가능 금액을 초과했습니다.', 400, false);
  }
  if (input.settlement === 'continue_keep') {
    const subscriber = await prisma.user.findUnique({
      where: { id: payment.userId },
      select: { cancelAtPeriodEnd: true },
    });
    if (subscriber?.cancelAtPeriodEnd) {
      return fail(
        'CANCEL_ALREADY_SCHEDULED',
        '고객이 구독 취소를 신청한 상태에서는 자동결제를 다시 켜지 않습니다.',
        400,
        false
      );
    }
  }

  const idempotencyKey = `refund:${input.refundRequestId}`;
  const existing = await prisma.paymentCancellation.findFirst({
    where: { OR: [{ refundRequestId: input.refundRequestId }, { idempotencyKey }] },
  });
  if (existing?.status === 'SUCCEEDED') {
    await settleRefundAccess({
      payment: accessPayment,
      refundRequestId: input.refundRequestId,
      settlement: input.settlement,
    });
    return {
      ok: true,
      cancellationId: existing.id,
      cancelAmount: existing.cancelAmount,
      balanceAmount: existing.balanceAmount,
      fullRefund: (existing.balanceAmount ?? remaining - existing.cancelAmount) === 0,
      alreadyRecorded: true,
    };
  }
  if (existing && existing.status !== 'FAILED' && existing.cancelAmount !== amount) {
    return fail('REFUND_AMOUNT_LOCKED', '같은 환불 신청은 처음 요청한 금액으로만 다시 처리할 수 있습니다.', 409, false);
  }

  let cancellation = existing;
  if (cancellation?.status === 'FAILED' && cancellation.cancelAmount !== amount) {
    cancellation = await prisma.paymentCancellation.update({
      where: { id: cancellation.id },
      data: { cancelAmount: amount, status: 'PROCESSING', errorCode: null, errorMessage: null },
    });
  }
  if (!cancellation) {
    try {
      cancellation = await prisma.paymentCancellation.create({
        data: {
          paymentId: payment.id,
          userId: payment.userId,
          refundRequestId: input.refundRequestId,
          provider: 'TOSS',
          cancelAmount: amount,
          reason: input.reason.slice(0, 200),
          idempotencyKey,
          status: 'PROCESSING',
          requestedBy: input.adminEmail,
        },
      });
    } catch (error) {
      if (!isUniqueConflict(error)) throw error;
      cancellation = await prisma.paymentCancellation.findFirst({
        where: { OR: [{ refundRequestId: input.refundRequestId }, { idempotencyKey }] },
      });
      if (!cancellation) throw error;
    }
  }

  const expectedBalance = remaining - amount;
  const looked = await invokeTossProxy('lookup_payment', { paymentKey: payment.tossPaymentKey });
  if (looked.ok && looked.balanceAmount === expectedBalance) {
    await markSucceeded(cancellation.id, looked.balanceAmount, looked.transactionKey);
    await settleRefundAccess({
      payment: accessPayment,
      refundRequestId: input.refundRequestId,
      settlement: input.settlement,
    });
    return {
      ok: true,
      cancellationId: cancellation.id,
      cancelAmount: amount,
      balanceAmount: looked.balanceAmount,
      fullRefund: expectedBalance === 0,
      alreadyRecorded: true,
    };
  }

  const cancelBody: Record<string, unknown> = {
    paymentKey: payment.tossPaymentKey,
    idempotencyKey,
    cancelReason: input.reason.slice(0, 200),
  };
  if (amount < payment.amount) cancelBody.cancelAmount = amount;
  const result = await invokeTossProxy('cancel', cancelBody);
  if (!result.ok || result.uncertain || result.code === 'CANCEL_BALANCE_UNKNOWN' || result.code === 'CANCEL_EXCEEDS_BALANCE') {
    await prisma.paymentCancellation.update({
      where: { id: cancellation.id },
      data: {
        status: result.uncertain ? 'NEEDS_REVIEW' : 'FAILED',
        errorCode: result.code || 'CANCEL_FAILED',
        errorMessage: result.message || null,
      },
    });
    return fail(
      result.uncertain ? 'CANCEL_UNCERTAIN' : result.code || 'CANCEL_FAILED',
      result.uncertain
        ? '취소 결과를 확인하고 있습니다. 같은 요청을 다시 누르면 조회 결과로 맞춥니다.'
        : '결제 취소에 실패했습니다.',
      result.uncertain ? 409 : 502,
      true
    );
  }

  const balanceAmount = result.balanceAmount ?? expectedBalance;
  try {
    await markSucceeded(cancellation.id, balanceAmount, result.transactionKey);
    await settleRefundAccess({
      payment: accessPayment,
      refundRequestId: input.refundRequestId,
      settlement: input.settlement,
    });
  } catch {
    await prisma.paymentCancellation.update({
      where: { id: cancellation.id },
      data: { status: 'NEEDS_REVIEW', errorCode: 'REFUND_DB_COMMIT_FAILED' },
    }).catch(() => undefined);
    return fail('REFUND_DB_COMMIT_FAILED', '취소는 접수되었으나 원장 저장을 다시 확인해야 합니다.', 500, true);
  }

  return {
    ok: true,
    cancellationId: cancellation.id,
    cancelAmount: amount,
    balanceAmount,
    fullRefund: balanceAmount === 0,
    alreadyRecorded: false,
  };
}

function fail(code: string, error: string, httpStatus: number, tossAttempted: boolean): RefundExecutionResult {
  return { ok: false, code, error, httpStatus, tossAttempted };
}

export async function hasOpenRefundRequest(userId: string): Promise<boolean> {
  const row = await prisma.refundRequest.findFirst({
    where: { userId, status: { in: [...OPEN_REFUND_STATUSES] } },
    select: { id: true },
  });
  return Boolean(row);
}
