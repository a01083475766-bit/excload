import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import { prisma } from '@/app/lib/prisma';
import {
  describeRefundPayment,
  OPEN_REFUND_REQUEST_STATUSES,
  sortRefundPaymentsByLatest,
} from '@/app/lib/toss/refund-payment-options';

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    }

    const user = await prisma.user.findUnique({
      where: { email: session.user.email },
      select: { id: true },
    });

    if (!user) {
      return NextResponse.json({ error: '사용자를 찾을 수 없습니다.' }, { status: 404 });
    }

    const [pendingRequest, payments, requests] = await Promise.all([
      prisma.refundRequest.findFirst({
        where: {
          userId: user.id,
          status: { in: [...OPEN_REFUND_REQUEST_STATUSES] },
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true, createdAt: true, paymentId: true, customerReason: true },
      }),
      prisma.payment.findMany({
        where: { userId: user.id, amount: { gt: 0 } },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true,
          amount: true,
          plan: true,
          createdAt: true,
          paymentProvider: true,
          tossPaymentKey: true,
          stripeSessionId: true,
          stripeInvoiceId: true,
          stripeSubscriptionId: true,
        },
      }),
      prisma.refundRequest.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true, paymentId: true, status: true, createdAt: true, customerReason: true, processedAt: true },
      }),
    ]);
    const refunded = payments.length
      ? await prisma.paymentCancellation.groupBy({
          by: ['paymentId'],
          where: { paymentId: { in: payments.map((row) => row.id) }, status: 'SUCCEEDED' },
          _sum: { cancelAmount: true },
        })
      : [];
    const refundedByPayment = new Map(refunded.map((row) => [row.paymentId, row._sum.cancelAmount ?? 0]));
    const openPaymentIds = new Set(
      requests
        .filter((row) => (OPEN_REFUND_REQUEST_STATUSES as readonly string[]).includes(row.status) && row.paymentId)
        .map((row) => row.paymentId as string),
    );

    return NextResponse.json({
      success: true,
      hasPendingRefund: !!pendingRequest,
      refundRequest: pendingRequest
        ? {
            id: pendingRequest.id,
            status: pendingRequest.status,
            paymentId: pendingRequest.paymentId,
            customerReason: pendingRequest.customerReason,
            createdAt: pendingRequest.createdAt.toISOString(),
          }
        : null,
      payments: sortRefundPaymentsByLatest(payments.map((row) => describeRefundPayment({
        id: row.id,
        amount: row.amount,
        plan: row.plan,
        paymentProvider: row.paymentProvider,
        hasTossPaymentKey: Boolean(row.tossPaymentKey),
        stripeSessionId: row.stripeSessionId,
        hasStripeLedger: Boolean(row.stripeInvoiceId || row.stripeSubscriptionId),
        paidAt: row.createdAt,
        refundedAmount: refundedByPayment.get(row.id) ?? 0,
        hasOpenRequest: openPaymentIds.has(row.id),
      })).filter((row) => row.selectable)),
      requests: requests.map((row) => ({
        id: row.id,
        paymentId: row.paymentId,
        status: row.status,
        customerReason: row.customerReason,
        createdAt: row.createdAt.toISOString(),
        processedAt: row.processedAt?.toISOString() ?? null,
      })),
    });
  } catch (error) {
    console.error('[Refund Status API] error:', error);
    return NextResponse.json({ error: '환불 상태 조회에 실패했습니다.' }, { status: 500 });
  }
}
