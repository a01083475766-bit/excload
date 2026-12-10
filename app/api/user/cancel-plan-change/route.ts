/**
 * 예약된 플랜 변경 취소
 */
import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import { prisma } from '@/app/lib/prisma';
import { hasOpenRefundRequest } from '@/app/lib/toss/execute-refund';

export async function POST() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    }

    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { pendingPlan: true },
    });

    if (await hasOpenRefundRequest(session.user.id)) {
      return NextResponse.json(
        {
          error: '환불 검토 중에는 플랜 변경 예약을 바꿀 수 없습니다.',
          code: 'REFUND_IN_PROGRESS',
        },
        { status: 409 }
      );
    }

    if (!user?.pendingPlan) {
      return NextResponse.json({
        success: true,
        message: '예약된 플랜 변경이 없습니다.',
      });
    }

    await prisma.user.update({
      where: { id: session.user.id },
      data: {
        pendingPlan: null,
        pendingPlanApplyAt: null,
      },
    });

    return NextResponse.json({
      success: true,
      message: '플랜 변경 예약이 취소되었습니다.',
    });
  } catch (error) {
    console.error('[cancel-plan-change]', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '플랜 변경 예약 취소에 실패했습니다.' },
      { status: 500 }
    );
  }
}
