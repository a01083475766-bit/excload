/**
 * 카드창 단계의 취소·실패 기록. 토스 시크릿 API는 호출하지 않는다.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import { createCardAttempt, cardWidgetEventStatus } from '@/app/lib/toss/attempts';
import { classifyTossFailure } from '@/app/lib/toss/failure-class';
import { CARD_REGISTER_CANCELED_MESSAGE, CARD_REGISTER_SYSTEM_MESSAGE } from '@/app/lib/toss/messages';
import { sanitizePaymentText } from '@/app/lib/toss/payment-guards';

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  }
  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const code = typeof body.code === 'string' ? body.code.slice(0, 80) : '';
  const message = sanitizePaymentText(body.message);
  const plan = body.plan === 'YEARLY' || body.plan === 'yearly' ? 'YEARLY' : 'PRO';
  const status = cardWidgetEventStatus(code);
  const failureClass = status === 'CANCELED' ? 'customer' : classifyTossFailure(code, message);
  await createCardAttempt({
    userId: session.user.id,
    plan,
    status,
    errorCode: code || (status === 'CANCELED' ? 'USER_CANCEL' : 'CARD_WIDGET_FAILED'),
    errorMessage: message,
    failureClass,
  });
  return NextResponse.json({
    ok: true,
    error: status === 'CANCELED'
      ? CARD_REGISTER_CANCELED_MESSAGE
      : failureClass === 'system'
        ? CARD_REGISTER_SYSTEM_MESSAGE
        : '카드 등록에 실패했습니다. 카드 정보를 확인해 주세요.',
  });
}
