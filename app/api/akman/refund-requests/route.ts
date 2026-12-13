import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import { prisma } from '@/app/lib/prisma';
import { isAdminEmail } from '@/app/lib/admin-auth';
import { executeTossRefund } from '@/app/lib/toss/execute-refund';
import { paymentControlsCurrentAccess, type RefundSettlement } from '@/app/lib/toss/refund-settlement';
import { summarizeRefundUsage } from '@/app/lib/toss/refund-usage-review';
import { appendAdminNotes, parseWonInput, validatePartialAmount } from '@/app/lib/toss/refund-admin-view';

function parsePartialRefundAmount(
  value: number | string | undefined,
  remaining: number
): { ok: true; amount: number } | { ok: false; error: string } {
  const parsed = typeof value === 'number'
    ? Number.isInteger(value)
      ? { ok: true as const, amount: value }
      : { ok: false as const, error: '환불 금액은 원 단위 정수만 입력할 수 있습니다.' }
    : parseWonInput(String(value ?? ''));
  if (!parsed.ok) return parsed;
  const checked = validatePartialAmount(parsed.amount, remaining);
  return checked.ok ? { ok: true, amount: parsed.amount } : checked;
}

type RefundStatus =
  | 'REQUESTED'
  | 'APPROVED'
  | 'PROCESSING'
  | 'PARTIAL_REFUNDED'
  | 'COMPLETED'
  | 'FAILED'
  | 'NEEDS_REVIEW'
  | 'REJECTED';

export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    }
    if (!isAdminEmail(session.user.email)) {
      return NextResponse.json({ error: '관리자 권한이 필요합니다.' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status') as RefundStatus | null;
    const allowed: RefundStatus[] = ['REQUESTED', 'APPROVED', 'PROCESSING', 'PARTIAL_REFUNDED', 'COMPLETED', 'FAILED', 'NEEDS_REVIEW', 'REJECTED'];
    const where = status && allowed.includes(status) ? { status } : undefined;

    const requests = await prisma.refundRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const userIds = [...new Set(requests.map((row) => row.userId).filter((id): id is string => Boolean(id)))];
    const paymentIds = [...new Set(requests.map((row) => row.paymentId).filter((id): id is string => Boolean(id)))];
    const [users, payments, cancellations, pointHistory, orderSyncBatches, shipmentUploads, courierDownloads] = await Promise.all([
      prisma.user.findMany({
        where: { id: { in: userIds } },
        select: {
          id: true,
          email: true,
          name: true,
          plan: true,
          points: true,
          createdAt: true,
          subscriptionStatus: true,
          nextBillingDate: true,
          cancelAtPeriodEnd: true,
        },
      }),
      prisma.payment.findMany({
        where: { id: { in: paymentIds } },
        select: {
          id: true,
          amount: true,
          plan: true,
          paymentProvider: true,
          stripeSubscriptionId: true,
          createdAt: true,
        },
      }),
      prisma.paymentCancellation.findMany({
        where: { paymentId: { in: paymentIds } },
        select: {
          paymentId: true,
          refundRequestId: true,
          cancelAmount: true,
          status: true,
          tossTransactionKey: true,
          completedAt: true,
          createdAt: true,
          balanceAmount: true,
          errorCode: true,
          errorMessage: true,
        },
      }),
      prisma.pointHistory.findMany({
        where: { userId: { in: userIds } },
        orderBy: { createdAt: 'desc' },
        take: 2000,
        select: { userId: true, change: true, reason: true, createdAt: true },
      }),
      prisma.orderSyncBatch.findMany({
        where: { userId: { in: userIds } },
        select: { userId: true, createdAt: true },
      }),
      prisma.shipmentUploadBatch.findMany({
        where: { userId: { in: userIds } },
        select: { userId: true, createdAt: true },
      }),
      prisma.courierDownloadBundle.findMany({
        where: { userId: { in: userIds } },
        select: { userId: true, createdAt: true },
      }),
    ]);
    const userById = new Map(users.map((row) => [row.id, row]));
    const paymentById = new Map(payments.map((row) => [row.id, row]));
    const seoulDay = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const seoulStart = new Date(`${seoulDay}T00:00:00+09:00`);
    const [statusGroups, completedRefund, todayRefund, linkedPayments] = await Promise.all([
      prisma.refundRequest.groupBy({ by: ['status'], _count: { _all: true } }),
      prisma.paymentCancellation.aggregate({ where: { status: 'SUCCEEDED' }, _sum: { cancelAmount: true } }),
      prisma.paymentCancellation.aggregate({
        where: { status: 'SUCCEEDED', completedAt: { gte: seoulStart } },
        _sum: { cancelAmount: true },
      }),
      prisma.refundRequest.findMany({
        where: { paymentId: { not: null } },
        distinct: ['paymentId'],
        select: { paymentId: true },
      }).then((rows) =>
        prisma.payment.findMany({
          where: { id: { in: rows.map((row) => row.paymentId).filter((id): id is string => Boolean(id)) } },
          select: { amount: true },
        })
      ),
    ]);
    const statusCounts = Object.fromEntries(statusGroups.map((row) => [row.status, row._count._all]));

    const mapped = await Promise.all(requests.map(async (row) => {
        const member = row.userId ? userById.get(row.userId) : undefined;
        const payment = row.paymentId ? paymentById.get(row.paymentId) : undefined;
        const related = cancellations.filter((item) => item.paymentId === row.paymentId);
        const succeeded = related.filter((item) => item.status === 'SUCCEEDED');
        const refundedAmount = succeeded.reduce((sum, item) => sum + item.cancelAmount, 0);
        const attempt = related
          .filter((item) => item.refundRequestId === row.id)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
        const userHistory = pointHistory.filter((item) => item.userId === row.userId);
        const hold = userHistory.find((item) => item.reason === 'REFUND_REQUEST_HOLD' && item.change < 0);
        const heldPoints = hold ? Math.abs(hold.change) : 0;
        const restored = userHistory.some((item) => item.reason === `REFUND_REQUEST_RESTORE:${row.id}`);
        const endedFree = userHistory.some(
          (item) => item.reason === 'PAID_ACCESS_ENDED_FREE_USAGE' && item.createdAt >= row.createdAt
        );
        const inWindow = (createdAt: Date) => payment && createdAt > payment.createdAt && createdAt <= row.createdAt;
        return {
          ...row,
          accountNumber: row.accountNumber ? `${row.accountNumber.slice(0, 2)}****` : null,
          member: member
            ? {
                email: member.email,
                name: member.name,
                plan: member.plan,
                points: member.points,
                createdAt: member.createdAt.toISOString(),
                subscriptionStatus: member.subscriptionStatus,
                nextBillingDate: member.nextBillingDate?.toISOString() ?? null,
                cancelAtPeriodEnd: member.cancelAtPeriodEnd,
              }
            : null,
          payment: payment
            ? {
                amount: payment.amount,
                plan: payment.plan,
                provider: payment.paymentProvider || 'STRIPE',
                paidAt: payment.createdAt.toISOString(),
                refundedAmount,
                remainingAmount: Math.max(0, payment.amount - refundedAmount),
                controlsCurrentAccess: row.userId
                  ? await paymentControlsCurrentAccess({
                      id: payment.id,
                      userId: row.userId,
                      plan: payment.plan,
                      createdAt: payment.createdAt,
                      paymentProvider: payment.paymentProvider,
                      stripeSubscriptionId: payment.stripeSubscriptionId,
                    })
                  : false,
              }
            : null,
          attempt: attempt
            ? {
                status: attempt.status,
                cancelAmount: attempt.cancelAmount,
                balanceAmount: attempt.balanceAmount,
                errorCode: attempt.errorCode,
                errorMessage: attempt.errorMessage,
                hasTransactionKey: Boolean(attempt.tossTransactionKey),
                createdAt: attempt.createdAt.toISOString(),
                completedAt: attempt.completedAt?.toISOString() ?? null,
              }
            : null,
          usageHold: {
            beforePoints: heldPoints,
            heldPoints,
            currentPoints: member?.points ?? 0,
            restorePoints: restored || endedFree || row.settlement === 'end' ? 0 : heldPoints,
          },
          usageReview: payment
            ? summarizeRefundUsage({
                paidAt: payment.createdAt,
                requestedAt: row.createdAt,
                amount: payment.amount,
                refundedAmount,
                history: userHistory.map((item) => ({ change: item.change, reason: item.reason, createdAt: item.createdAt })),
                orderSyncBatches: orderSyncBatches.filter((item) => item.userId === row.userId && inWindow(item.createdAt)).length,
                shipmentUploads: shipmentUploads.filter((item) => item.userId === row.userId && inWindow(item.createdAt)).length,
                courierDownloads: courierDownloads.filter((item) => item.userId === row.userId && inWindow(item.createdAt)).length,
              })
            : null,
        };
    }));

    return NextResponse.json({
      success: true,
      summary: {
        requested: (statusCounts.REQUESTED || 0) + (statusCounts.APPROVED || 0),
        processing: statusCounts.PROCESSING || 0,
        completed: statusCounts.COMPLETED || 0,
        partial: statusCounts.PARTIAL_REFUNDED || 0,
        failed: (statusCounts.FAILED || 0) + (statusCounts.NEEDS_REVIEW || 0),
        rejected: statusCounts.REJECTED || 0,
        linkedPaymentAmount: linkedPayments.reduce((sum, row) => sum + row.amount, 0),
        completedRefundAmount: completedRefund._sum.cancelAmount ?? 0,
        todayCompletedRefundAmount: todayRefund._sum.cancelAmount ?? 0,
      },
      fetchedAt: new Date().toISOString(),
      requests: mapped,
    });
  } catch (error) {
    console.error('[Akman Refund Requests API][GET] error:', error);
    return NextResponse.json({ error: '환불 신청 목록 조회 실패' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    }
    if (!isAdminEmail(session.user.email)) {
      return NextResponse.json({ error: '관리자 권한이 필요합니다.' }, { status: 403 });
    }

    const body = (await request.json().catch(() => ({}))) as {
      id?: string;
      status?: RefundStatus;
      action?: 'reject' | 'full' | 'partial';
      amount?: number | string;
      access?: 'continue' | 'end';
      renewal?: 'stop' | 'keep';
      customerConsent?: boolean;
      decisionNote?: string;
      adminNote?: string;
      partialReason?: string;
    };

    const id = (body.id || '').trim();
    const action = body.action || (body.status === 'REJECTED' ? 'reject' : '');
    const status = (body.status || (action === 'reject' ? 'REJECTED' : undefined)) as RefundStatus | undefined;
    const allowed: RefundStatus[] = ['REQUESTED', 'APPROVED', 'PROCESSING', 'PARTIAL_REFUNDED', 'COMPLETED', 'FAILED', 'NEEDS_REVIEW', 'REJECTED'];

    if (!id || (action !== 'reject' && action !== 'full' && action !== 'partial' && (!status || !allowed.includes(status)))) {
      return NextResponse.json({ error: 'id와 유효한 처리 방법이 필요합니다.' }, { status: 400 });
    }

    if (action === 'full' || action === 'partial') {
      const settlement: RefundSettlement =
        action === 'full' || body.access === 'end'
          ? 'end'
          : body.renewal === 'keep'
            ? 'continue_keep'
            : body.access === 'continue'
              ? 'continue_stop'
              : 'end';
      if (action === 'partial' && body.access !== 'continue' && body.access !== 'end') {
        return NextResponse.json({ error: '부분 환불은 이용 유지 또는 이용 종료를 선택해야 합니다.' }, { status: 400 });
      }
      if (settlement === 'continue_keep' && body.customerConsent !== true) {
        return NextResponse.json({ error: '정기결제를 유지하려면 고객 동의를 확인해야 합니다.' }, { status: 400 });
      }
      const current = await prisma.refundRequest.findUnique({
        where: { id },
        select: {
          id: true,
          userId: true,
          paymentId: true,
          status: true,
          settlement: true,
          customerReason: true,
          reason: true,
          processedAt: true,
        },
      });
      if (!current?.paymentId) {
        return NextResponse.json({ error: '환불 신청에 연결된 결제가 없습니다.' }, { status: 400 });
      }
      if (current.status === 'REJECTED' || current.status === 'COMPLETED' || current.status === 'PARTIAL_REFUNDED') {
        return NextResponse.json({ error: '이미 종료된 환불 신청입니다.' }, { status: 409 });
      }
      if (!current.userId) {
        return NextResponse.json({ error: '탈퇴하여 분리 보관된 환불 신청입니다.' }, { status: 409 });
      }
      const refundUserId = current.userId;
      const subscriber = await prisma.user.findUnique({
        where: { id: refundUserId },
        select: { cancelAtPeriodEnd: true },
      });
      if (settlement === 'continue_keep' && subscriber?.cancelAtPeriodEnd) {
        return NextResponse.json(
          { error: '고객이 구독 취소를 신청한 상태에서는 자동결제를 다시 켜지 않습니다.' },
          { status: 400 }
        );
      }
      const payment = await prisma.payment.findUnique({
        where: { id: current.paymentId },
        select: { amount: true },
      });
      const refunded = await prisma.paymentCancellation.aggregate({
        where: { paymentId: current.paymentId, status: 'SUCCEEDED', refundRequestId: { not: current.id } },
        _sum: { cancelAmount: true },
      });
      const remaining = (payment?.amount ?? 0) - (refunded._sum.cancelAmount ?? 0);
      const parsedAmount = action === 'full'
        ? (Number.isInteger(remaining) && remaining >= 1
          ? { ok: true as const, amount: remaining }
          : { ok: false as const, error: '환불 금액이 올바르지 않습니다.' })
        : parsePartialRefundAmount(body.amount, remaining);
      if (!parsedAmount.ok) {
        return NextResponse.json({ error: parsedAmount.error, code: 'REFUND_AMOUNT_INVALID' }, { status: 400 });
      }
      const amount = parsedAmount.amount;
      const claimed = await prisma.refundRequest.updateMany({
        where: { id, status: { in: ['REQUESTED', 'APPROVED', 'FAILED', 'NEEDS_REVIEW', 'PROCESSING'] } },
        data: { status: 'PROCESSING', settlement },
      });
      if (claimed.count === 0) {
        return NextResponse.json({ error: '이미 처리 중인 환불 신청입니다.' }, { status: 409 });
      }
      const outcome = await executeTossRefund({
        paymentId: current.paymentId,
        amount,
        reason: [current.customerReason || current.reason || '관리자 환불', body.partialReason?.trim()]
          .filter(Boolean)
          .join(' / ')
          .slice(0, 200),
        adminEmail: session.user.email,
        refundRequestId: current.id,
        settlement,
        customerConsent: body.customerConsent === true,
      });
      if (!outcome.ok) {
        await prisma.refundRequest.update({
          where: { id: current.id },
          data: outcome.tossAttempted
            ? {
                status: outcome.code === 'CANCEL_UNCERTAIN' || outcome.code === 'REFUND_DB_COMMIT_FAILED' ? 'NEEDS_REVIEW' : 'FAILED',
                reviewedBy: session.user.email,
                processedAt: new Date(),
              }
            : {
                status: current.status,
                settlement: current.settlement,
                processedAt: current.processedAt,
              },
        });
        return NextResponse.json({ error: outcome.error, code: outcome.code }, { status: outcome.httpStatus });
      }
      const updated = await prisma.refundRequest.update({
        where: { id: current.id },
        data: {
          status: outcome.fullRefund ? 'COMPLETED' : 'PARTIAL_REFUNDED',
          settlement,
          reason: appendAdminNotes(current.reason, [
            body.partialReason?.trim() ? `[부분 환불 사유] ${body.partialReason.trim().slice(0, 300)}` : null,
            body.adminNote?.trim() ? `[내부 메모] ${body.adminNote.trim().slice(0, 300)}` : null,
          ]),
          reviewedBy: session.user.email,
          processedAt: new Date(),
        },
      });
      return NextResponse.json({ success: true, request: updated, refund: outcome });
    }

    if (!status || !allowed.includes(status)) {
      return NextResponse.json({ error: 'id와 유효한 status가 필요합니다.' }, { status: 400 });
    }

    if (status === 'REJECTED' && (body.decisionNote || '').trim().length < 2) {
      return NextResponse.json({ error: '고객에게 전달할 거절 사유를 입력해 주세요.' }, { status: 400 });
    }

    if (status === 'REJECTED') {
      const current = await prisma.refundRequest.findUnique({
        where: { id },
        select: { paymentId: true, status: true },
      });
      if (current && (current.status === 'COMPLETED' || current.status === 'PARTIAL_REFUNDED' || current.status === 'REJECTED')) {
        return NextResponse.json({ error: '이미 종료된 환불 신청입니다.' }, { status: 409 });
      }
      if (current?.paymentId) {
        const refunded = await prisma.paymentCancellation.findFirst({
          where: { paymentId: current.paymentId, status: 'SUCCEEDED' },
          select: { id: true },
        });
        if (refunded) {
          return NextResponse.json(
            { error: '이미 취소된 금액이 있어 거절만으로 되돌릴 수 없습니다.' },
            { status: 409 }
          );
        }
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const current = await tx.refundRequest.findUnique({
        where: { id },
        select: { id: true, userId: true, status: true, paymentId: true, reason: true },
      });

      if (!current) {
        throw new Error('환불 신청 내역을 찾을 수 없습니다.');
      }
      if (status === 'REJECTED' && current.paymentId) {
        const refunded = await tx.paymentCancellation.findFirst({
          where: { paymentId: current.paymentId, status: 'SUCCEEDED' },
          select: { id: true },
        });
        if (refunded) {
          throw new Error('이미 취소된 금액이 있어 거절만으로 되돌릴 수 없습니다.');
        }
      }

      const next = await tx.refundRequest.update({
        where: { id },
        data: {
          status,
          reviewedBy: session.user.email,
          processedAt: status === 'REQUESTED' ? null : new Date(),
          reason:
            status === 'REJECTED'
              ? appendAdminNotes(current.reason, [
                  `[고객 안내] ${(body.decisionNote || '').trim().slice(0, 300)}`,
                  body.adminNote?.trim() ? `[내부 메모] ${body.adminNote.trim().slice(0, 300)}` : null,
                ])
              : current.reason,
        },
      });

      // REJECTED 전환 시, 환불 신청 시점에 차감(보류)했던 사용량을 1회 복구
      const rejectedNow =
        status === 'REJECTED' &&
        ['REQUESTED', 'APPROVED', 'FAILED', 'NEEDS_REVIEW', 'PROCESSING'].includes(current.status);

      if (rejectedNow) {
        if (!current.userId) {
          throw new Error('탈퇴하여 분리 보관된 환불 신청입니다.');
        }
        const refundUserId = current.userId;
        const restoreReason = `REFUND_REQUEST_RESTORE:${id}`;
        const alreadyRestored = await tx.pointHistory.findFirst({
          where: {
            userId: refundUserId,
            reason: restoreReason,
          },
          select: { id: true },
        });

        if (!alreadyRestored) {
          const holdHistory = await tx.pointHistory.findFirst({
            where: {
              userId: refundUserId,
              reason: 'REFUND_REQUEST_HOLD',
              change: { lt: 0 },
            },
            orderBy: { createdAt: 'desc' },
            select: { change: true },
          });

          const restoreAmount = holdHistory ? Math.abs(holdHistory.change) : 0;
          if (restoreAmount > 0) {
            await tx.user.update({
              where: { id: refundUserId },
              data: { points: { increment: restoreAmount } },
            });
            await tx.pointHistory.create({
              data: {
                userId: refundUserId,
                change: restoreAmount,
                reason: restoreReason,
              },
            });
          }
        }
      }

      return next;
    });

    return NextResponse.json({ success: true, request: updated });
  } catch (error) {
    console.error('[Akman Refund Requests API][PATCH] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '환불 신청 상태 변경 실패' },
      { status: 500 }
    );
  }
}
