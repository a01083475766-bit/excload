import { prisma } from '@/app/lib/prisma';
import { readStoredBillingKey } from '@/app/lib/toss/billing-key-secret';
import { invokeTossProxy } from '@/app/lib/toss/proxy-client';

async function recordAttempt(data: {
  userId: string;
  reason: string;
  status: string;
  stage: string;
  errorCode?: string | null;
  failureClass?: string;
}) {
  try {
    await prisma.paymentAttempt.create({
      data: {
        userId: data.userId,
        attemptType: data.reason,
        stage: data.stage,
        status: data.status,
        failureClass: data.failureClass,
        errorCode: data.errorCode,
      },
    });
  } catch {
    // 기록 실패가 삭제 결과 자체를 바꾸지 않게 한다.
  }
}

export async function retireTossBillingKey(input: {
  userId: string;
  stored: string | null;
  reason: 'CARD_DELETE' | 'CARD_REPLACE' | 'ACCOUNT_PURGE';
}): Promise<{ ok: boolean; code: string }> {
  if (!input.stored) return { ok: true, code: 'NO_BILLING_KEY' };
  const opened = readStoredBillingKey(input.stored);
  if (!opened.ok) {
    await recordAttempt({
      userId: input.userId,
      reason: input.reason,
      stage: 'DB_COMMIT',
      status: 'FAILED',
      failureClass: 'system',
      errorCode: opened.code,
    });
    return { ok: false, code: opened.code };
  }

  const result = await invokeTossProxy('delete_billing_key', { billingKey: opened.billingKey });
  const alreadyGone = result.httpStatus === 404;
  if (result.ok || alreadyGone) {
    await recordAttempt({
      userId: input.userId,
      reason: input.reason,
      stage: 'DONE',
      status: 'SUCCEEDED',
      errorCode: alreadyGone ? 'BILLING_KEY_ALREADY_DELETED' : null,
    });
    return { ok: true, code: alreadyGone ? 'BILLING_KEY_ALREADY_DELETED' : 'DELETED' };
  }

  await recordAttempt({
    userId: input.userId,
    reason: input.reason,
    stage: 'TOSS',
    status: result.uncertain ? 'NEEDS_REVIEW' : 'FAILED',
    failureClass: 'system',
    errorCode: result.code || 'BILLING_KEY_DELETE_FAILED',
  });
  return { ok: false, code: result.code || 'BILLING_KEY_DELETE_FAILED' };
}
