import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import { prisma } from '@/app/lib/prisma';
import { isPaidDbPlan } from '@/app/lib/subscription/plan-change';
import { isCancelPeriodExpired } from '@/app/lib/subscription/paid-period-expiry';
import { retireTossBillingKey } from '@/app/lib/toss/retire-billing-key';
import { hasOpenRefundRequest } from '@/app/lib/toss/execute-refund';

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    }

    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: {
        tossBillingKey: true,
        tossCardCompany: true,
        tossCardNumberMask: true,
      },
    });

    if (!user) {
      return NextResponse.json({ error: '사용자를 찾을 수 없습니다.' }, { status: 404 });
    }

    const hasBillingKey = !!user.tossBillingKey;
    const cardSummary = [user.tossCardCompany, user.tossCardNumberMask]
      .filter((v): v is string => !!v && v.trim().length > 0)
      .join(' ');

    return NextResponse.json({
      ok: true,
      hasBillingKey,
      cardSummary: cardSummary || null,
      cardCompany: user.tossCardCompany || null,
      cardNumberMask: user.tossCardNumberMask || null,
    });
  } catch (error) {
    console.error('[Toss Card API] error', error instanceof Error ? error.name : 'error');
    return NextResponse.json({ error: '결제카드 조회에 실패했습니다.' }, { status: 500 });
  }
}

export async function DELETE() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    }

    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: {
        id: true,
        plan: true,
        tossBillingKey: true,
        cancelAtPeriodEnd: true,
        nextBillingDate: true,
      },
    });

    if (!user) {
      return NextResponse.json({ error: '사용자를 찾을 수 없습니다.' }, { status: 404 });
    }

    if (await hasOpenRefundRequest(user.id)) {
      return NextResponse.json(
        {
          error: '환불 검토 중에는 결제카드를 삭제할 수 없습니다.',
          code: 'REFUND_IN_PROGRESS',
        },
        { status: 409 }
      );
    }

    const periodStillOpen = isPaidDbPlan(user.plan) && !isCancelPeriodExpired(user);
    if (periodStillOpen) {
      return NextResponse.json(
        {
          error:
            '유료 플랜 이용 중에는 카드 삭제 대신 구독 해지 예약을 먼저 진행해 주세요.',
        },
        { status: 409 }
      );
    }

    if (!user.tossBillingKey) {
      return NextResponse.json({ ok: true, hasBillingKey: false });
    }

    const retired = await retireTossBillingKey({
      userId: user.id,
      stored: user.tossBillingKey,
      reason: 'CARD_DELETE',
    });
    if (!retired.ok) {
      return NextResponse.json(
        { error: '카드 삭제를 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.', code: retired.code },
        { status: 502 }
      );
    }

    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: {
          tossBillingKey: null,
          tossCardCompany: null,
          tossCardNumberMask: null,
          tossChargeCooldownUntil: null,
        },
      }),
      prisma.subscription.updateMany({
        where: {
          userId: user.id,
          paymentProvider: 'TOSS',
        },
        data: {
          tossBillingKey: null,
        },
      }),
    ]);

    return NextResponse.json({ ok: true, hasBillingKey: false });
  } catch (error) {
    console.error('[Toss Card DELETE API] error', error instanceof Error ? error.name : 'error');
    return NextResponse.json({ error: '결제카드 삭제에 실패했습니다.' }, { status: 500 });
  }
}
