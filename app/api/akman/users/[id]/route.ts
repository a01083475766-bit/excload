/**
 * 관리자 사용자 상세 조회 API
 * 
 * ⚠️ EXCLOAD CONSTITUTION v4.2 준수
 * 관리자 시스템은 파이프라인 구조와 독립적으로 동작합니다.
 */

import type { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import { prisma } from '@/app/lib/prisma';
import { isAdminEmail } from '@/app/lib/admin-auth';

async function findUserByIdentifier(identifier: string) {
  const trimmed = identifier.trim();
  if (!trimmed) return null;

  const include = {
    pointHistory: {
      orderBy: { createdAt: 'desc' as const },
    },
  };

  const byId = await prisma.user.findUnique({ where: { id: trimmed }, include });
  if (byId) return byId;

  if (trimmed.includes('@')) {
    const byEmail = await prisma.user.findUnique({
      where: { email: trimmed.toLowerCase() },
      include,
    });
    if (byEmail) return byEmail;
  }

  const normalizedPhone = trimmed.replace(/[^0-9]/g, '');
  if (normalizedPhone.length >= 10) {
    const byPhone = await prisma.user.findUnique({
      where: { phone: normalizedPhone },
      include,
    });
    if (byPhone) return byPhone;
  }

  return null;
}

/**
 * GET /api/akman/users/[id]
 * 관리자가 사용자 상세 정보 조회 (cuid · 이메일 · 전화번호)
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // 관리자 권한 확인
    const session = await getServerSession(authOptions);

    if (!session || !session.user || !session.user.email) {
      return Response.json(
        { success: false, error: '로그인이 필요합니다.' },
        { status: 401 }
      );
    }

    if (!isAdminEmail(session.user.email)) {
      return Response.json(
        { success: false, error: '관리자 권한이 필요합니다.' },
        { status: 403 }
      );
    }

    const { id: identifier } = await params;

    if (!identifier) {
      return Response.json(
        { success: false, message: 'User ID가 필요합니다.' },
        { status: 400 }
      );
    }

    const user = await findUserByIdentifier(identifier);

    if (!user) {
      return Response.json(
        { success: false, message: 'User not found' },
        { status: 404 }
      );
    }

    const userId = user.id;
    const { passwordHash: _passwordHash, tossBillingKey: _tossBillingKey, ...safeUser } = user;

    // 결제 내역 조회 (Payment 모델이 있을 경우)
    let payments: any[] = [];
    try {
      payments = await prisma.payment.findMany({
        where: { userId },
        orderBy: {
          createdAt: 'desc',
        },
      });
    } catch (error) {
      console.error('[Admin User Detail API] Payment 조회 실패', error instanceof Error ? error.name : 'error');
    }

    return Response.json({
      success: true,
      user: {
        ...safeUser,
        createdAt: user.createdAt.toISOString(),
        pointHistory: user.pointHistory.map((h) => ({
          ...h,
          createdAt: h.createdAt.toISOString(),
        })),
        payments: payments.map((p) => {
          const { tossPaymentKey: _tossPaymentKey, ...safePayment } = p;
          return {
            ...safePayment,
            createdAt: p.createdAt.toISOString(),
          };
        }),
      },
    });
  } catch (error) {
    console.error('[Admin User Detail API] 에러:', error);
    return Response.json(
      {
        success: false,
        error: error instanceof Error ? error.message : '사용자 상세 정보 조회 실패',
      },
      { status: 500 }
    );
  }
}
