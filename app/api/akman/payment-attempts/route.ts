/**
 * 관리자 결제 시도 조회. 재청구 기능은 없다.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import { prisma } from '@/app/lib/prisma';
import { isAdminEmail } from '@/app/lib/admin-auth';

function startOfDay(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email || !isAdminEmail(session.user.email)) {
    return NextResponse.json({ error: '관리자 권한이 필요합니다.' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const status = searchParams.get('status') || '';
  const attemptType = searchParams.get('type') || '';
  const from = startOfDay(searchParams.get('from'));
  const to = startOfDay(searchParams.get('to'));
  const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
  const pageSize = 30;
  const where = {
    ...(status ? { status } : {}),
    ...(attemptType ? { attemptType } : {}),
    ...(from || to
      ? {
          createdAt: {
            ...(from ? { gte: from } : {}),
            ...(to ? { lt: new Date(to.getTime() + 24 * 60 * 60 * 1000) } : {}),
          },
        }
      : {}),
  };

  const [total, rows, grouped] = await Promise.all([
    prisma.paymentAttempt.count({ where }),
    prisma.paymentAttempt.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        userId: true,
        attemptType: true,
        plan: true,
        amount: true,
        orderId: true,
        stage: true,
        status: true,
        failureClass: true,
        errorCode: true,
        errorMessage: true,
        reconcileCount: true,
        createdAt: true,
        updatedAt: true,
        user: { select: { email: true } },
      },
    }),
    prisma.paymentAttempt.groupBy({
      by: ['attemptType', 'status', 'errorCode'],
      where,
      _count: { _all: true },
      _sum: { amount: true },
    }),
  ]);

  const summary = {
    cardRegisterAttempts: 0,
    chargeAttempts: 0,
    succeededCount: 0,
    succeededAmount: 0,
    cardRegisterFailed: 0,
    initialChargeFailed: 0,
    renewalFailed: 0,
    canceled: 0,
    ipBlocked: 0,
    proxyOrServerError: 0,
    needsReview: 0,
  };
  for (const row of grouped) {
    const count = row._count._all;
    if (row.attemptType === 'CARD_REGISTER') summary.cardRegisterAttempts += count;
    else summary.chargeAttempts += count;
    if (row.status === 'SUCCEEDED' && row.attemptType !== 'CARD_REGISTER') {
      summary.succeededCount += count;
      summary.succeededAmount += row._sum.amount || 0;
    }
    if (row.status === 'FAILED' && row.attemptType === 'CARD_REGISTER') summary.cardRegisterFailed += count;
    if (row.status === 'FAILED' && row.attemptType === 'INITIAL_CHARGE') summary.initialChargeFailed += count;
    if (row.status === 'FAILED' && (row.attemptType === 'RENEWAL' || row.attemptType === 'MANUAL_RETRY')) {
      summary.renewalFailed += count;
    }
    if (row.status === 'CANCELED') summary.canceled += count;
    if (row.status === 'NEEDS_REVIEW') summary.needsReview += count;
    if (row.errorCode === 'API_KEY_ACCESS_DENIED') summary.ipBlocked += count;
    if (row.errorCode?.startsWith('PROXY_') || row.errorCode === 'DB_COMMIT_FAILED') {
      summary.proxyOrServerError += count;
    }
  }

  return NextResponse.json({
    success: true,
    summary,
    attempts: rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      email: row.user.email,
      attemptType: row.attemptType,
      plan: row.plan,
      amount: row.amount,
      orderId: row.orderId,
      stage: row.stage,
      status: row.status,
      failureClass: row.failureClass,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
      reconcileCount: row.reconcileCount,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  });
}
