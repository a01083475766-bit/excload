/**
 * 토스 빌링키 발급. 시크릿 키 호출은 결제 프록시만 한다.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import {
  canStartPaidCheckout,
  getNewPaidCheckoutBlockMessage,
} from '@/app/lib/open-beta-policy';
import { notifyPaymentAlert } from '@/app/lib/toss/alerts';
import {
  CardAttemptAlreadyExistsError,
  createCardAttempt,
  findCardAttemptByAuthKey,
  markAttempt,
} from '@/app/lib/toss/attempts';
import { isRecoveryCiphertextExpired, openBillingKey, sealBillingKey } from '@/app/lib/toss/billing-key-secret';
import { retireTossBillingKey } from '@/app/lib/toss/retire-billing-key';
import { classifyTossFailure, isIpBlock, isSecretAuthError } from '@/app/lib/toss/failure-class';
import { CARD_REGISTER_SYSTEM_MESSAGE } from '@/app/lib/toss/messages';
import { liveClientKeyOutsideProduction } from '@/app/lib/toss/payment-guards';
import { invokeTossProxy } from '@/app/lib/toss/proxy-client';
import { hasOpenRefundRequest } from '@/app/lib/toss/execute-refund';

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id || !session.user.email) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    }
    if (await hasOpenRefundRequest(session.user.id)) {
      return NextResponse.json(
        {
          error: '환불 검토 중에는 카드를 등록하거나 변경할 수 없습니다.',
          code: 'REFUND_IN_PROGRESS',
        },
        { status: 409 }
      );
    }

    const { prisma } = await import('@/app/lib/prisma');
    const currentUser = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { plan: true, tossBillingKey: true },
    });
    if (!currentUser || !canStartPaidCheckout(currentUser.plan)) {
      return NextResponse.json(
        { error: getNewPaidCheckoutBlockMessage(), code: 'OPEN_BETA_PAID_CHECKOUT_DISABLED' },
        { status: 403 }
      );
    }

    if (liveClientKeyOutsideProduction()) {
      return NextResponse.json(
        { error: CARD_REGISTER_SYSTEM_MESSAGE, code: 'LIVE_PAYMENTS_DISABLED' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const authKey = typeof body.authKey === 'string' ? body.authKey : '';
    const customerKey = typeof body.customerKey === 'string' ? body.customerKey : '';
    const plan = body.plan === 'YEARLY' || body.plan === 'yearly' ? 'YEARLY' : 'PRO';

    if (!authKey || !customerKey) {
      return NextResponse.json({ error: 'authKey와 customerKey가 필요합니다.' }, { status: 400 });
    }
    if (customerKey !== session.user.id) {
      return NextResponse.json(
        { error: 'customerKey가 현재 로그인 사용자와 일치하지 않습니다.' },
        { status: 403 }
      );
    }

    const existing = await findCardAttemptByAuthKey(session.user.id, authKey);
    if (
      existing?.billingKeyForRecovery &&
      isRecoveryCiphertextExpired(existing.createdAt)
    ) {
      await prisma.paymentAttempt.update({
        where: { id: existing.id },
        data: {
          billingKeyForRecovery: null,
          status: 'NEEDS_REVIEW',
          stage: 'DB_COMMIT',
          errorCode: 'BILLING_KEY_RECOVERY_EXPIRED',
          errorMessage: null,
          failureClass: 'system',
        },
      });
      return NextResponse.json(
        {
          error: CARD_REGISTER_SYSTEM_MESSAGE,
          code: 'BILLING_KEY_RECOVERY_EXPIRED',
          uncertain: true,
        },
        { status: 500 }
      );
    }
    if (existing?.status === 'SUCCEEDED' || existing?.billingKeyForRecovery) {
      if (existing.billingKeyForRecovery) {
        const recovered = openBillingKey(existing.billingKeyForRecovery);
        if (!recovered) {
          return NextResponse.json(
            { error: CARD_REGISTER_SYSTEM_MESSAGE, code: 'BILLING_KEY_RECOVERY_FAILED', uncertain: true },
            { status: 500 }
          );
        }
        const sealedRecovered = sealBillingKey(recovered);
        if (!sealedRecovered) {
          return NextResponse.json(
            { error: CARD_REGISTER_SYSTEM_MESSAGE, code: 'BILLING_KEY_KEY_MISSING', uncertain: true },
            { status: 500 }
          );
        }
        await prisma.user.update({
          where: { id: session.user.id },
          data: { tossBillingKey: sealedRecovered },
        });
        await prisma.paymentAttempt.update({
          where: { id: existing.id },
          data: {
            billingKeyForRecovery: null,
            status: 'SUCCEEDED',
            stage: 'DONE',
            errorCode: null,
            errorMessage: null,
            failureClass: null,
          },
        });
      }
      return NextResponse.json({ ok: true, alreadyRegistered: true });
    }
    if (existing && (existing.status === 'FAILED' || existing.status === 'CANCELED')) {
      return NextResponse.json(
        { error: '카드 인증이 이미 종료되었습니다. 카드 등록을 다시 진행해 주세요.', code: 'AUTH_KEY_ALREADY_USED' },
        { status: 409 }
      );
    }
    if (existing) {
      return NextResponse.json(
        {
          error: '카드 등록을 이미 처리하고 있습니다. 잠시 후 구독 페이지에서 확인해 주세요.',
          code: 'CARD_REGISTER_IN_PROGRESS',
          uncertain: true,
        },
        { status: 409 }
      );
    }
    let attempt;
    try {
      attempt = await createCardAttempt({ userId: session.user.id, authKey, plan });
    } catch (error) {
      if (error instanceof CardAttemptAlreadyExistsError) {
        return NextResponse.json(
          {
            error: '카드 등록을 이미 처리하고 있습니다. 잠시 후 구독 페이지에서 확인해 주세요.',
            code: 'CARD_REGISTER_IN_PROGRESS',
            uncertain: true,
          },
          { status: 409 }
        );
      }
      throw error;
    }

    await markAttempt(attempt.id, { status: 'PROCESSING', stage: 'PROXY' });
    const result = await invokeTossProxy('issue', {
      authKey,
      customerKey,
      idempotencyKey: attempt.idempotencyKey,
    });

    if (!result.ok || !result.billingKey) {
      const failureClass = classifyTossFailure(result.code, result.message);
      const uncertain = result.uncertain;
      await markAttempt(attempt.id, {
        status: uncertain ? 'NEEDS_REVIEW' : 'FAILED',
        stage: 'TOSS',
        errorCode: result.code || 'BILLING_ISSUE_FAILED',
        errorMessage: result.message,
        failureClass,
      });
      if (isIpBlock(result.code) || isSecretAuthError(result.code) || result.code.startsWith('PROXY_')) {
        void notifyPaymentAlert({
          alertKey: `card:${result.code || 'proxy'}`,
          subject: isIpBlock(result.code) ? '토스 API IP 차단' : '카드 등록 시스템 장애',
          lines: [`시도 ${attempt.id}`, `코드 ${result.code}`],
        });
      }
      const system = failureClass === 'system' || uncertain;
      return NextResponse.json(
        {
          error: system ? CARD_REGISTER_SYSTEM_MESSAGE : '카드 등록에 실패했습니다. 카드 정보를 확인해 주세요.',
          code: result.code,
          uncertain,
        },
        { status: uncertain ? 409 : result.httpStatus || 400 }
      );
    }

    const sealedBillingKey = sealBillingKey(result.billingKey);
    if (!sealedBillingKey) {
      await markAttempt(attempt.id, {
        status: 'NEEDS_REVIEW',
        stage: 'DB_COMMIT',
        errorCode: 'BILLING_KEY_NOT_STORED',
        failureClass: 'system',
      });
      return NextResponse.json(
        { error: CARD_REGISTER_SYSTEM_MESSAGE, code: 'BILLING_KEY_KEY_MISSING', uncertain: true },
        { status: 500 }
      );
    }

    try {
      await prisma.user.update({
        where: { id: session.user.id },
        data: {
          tossBillingKey: sealedBillingKey,
          tossCardCompany: result.cardCompany || null,
          tossCardNumberMask: result.maskedCardNumber || null,
        },
      });
      await markAttempt(attempt.id, {
        status: 'SUCCEEDED',
        stage: 'DONE',
        errorCode: null,
        errorMessage: null,
        failureClass: null,
      });
      if (currentUser.tossBillingKey && currentUser.tossBillingKey !== sealedBillingKey) {
        await retireTossBillingKey({
          userId: session.user.id,
          stored: currentUser.tossBillingKey,
          reason: 'CARD_REPLACE',
        });
      }
    } catch {
      await markAttempt(attempt.id, {
        status: 'NEEDS_REVIEW',
        stage: 'DB_COMMIT',
        errorCode: 'BILLING_KEY_SAVE_FAILED',
        failureClass: 'system',
      }).catch(() => undefined);
      const sealed = sealBillingKey(result.billingKey);
      await prisma.paymentAttempt.update({
        where: { id: attempt.id },
        data: {
          billingKeyForRecovery: sealed,
          status: 'NEEDS_REVIEW',
          errorCode: sealed ? 'BILLING_KEY_SAVE_FAILED' : 'BILLING_KEY_NOT_STORED',
        },
      }).catch(() => undefined);
      void notifyPaymentAlert({
        alertKey: `card-save:${attempt.id}`,
        subject: '빌링키 발급 후 DB 저장 실패',
        lines: [`시도 ${attempt.id}`],
      });
      return NextResponse.json(
        { error: CARD_REGISTER_SYSTEM_MESSAGE, code: 'BILLING_KEY_SAVE_FAILED', uncertain: true },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      cardCompany: result.cardCompany || null,
      maskedCardNumber: result.maskedCardNumber || null,
    });
  } catch (error) {
    console.error('[Toss Billing] failed', error instanceof Error ? error.name : 'error');
    return NextResponse.json(
      { error: CARD_REGISTER_SYSTEM_MESSAGE, code: 'BILLING_ISSUE_EXCEPTION', uncertain: true },
      { status: 500 }
    );
  }
}
