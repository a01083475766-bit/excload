import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import { prisma } from '@/app/lib/prisma';
import { describeRefundPayment } from '@/app/lib/toss/refund-payment-options';

const REFUND_WINDOW_DAYS = 7;

function subtractDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() - days);
  return d;
}

export async function POST(_request: NextRequest) {
  try {
    const body = (await _request.json().catch(() => ({}))) as {
      paymentId?: string;
      customerReason?: string;
      bankName?: string;
      accountNumber?: string;
      accountHolder?: string;
      replyEmail?: string;
    };

    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    }

    const user = await prisma.user.findUnique({
      where: { email: session.user.email },
      select: { id: true, email: true, plan: true, points: true },
    });

    if (!user) {
      return NextResponse.json({ error: '사용자를 찾을 수 없습니다.' }, { status: 404 });
    }

    const paymentId = (body.paymentId || '').trim();
    const customerReason = (body.customerReason || '').trim();
    if (!paymentId || customerReason.length < 2) {
      return NextResponse.json(
        { error: '환불할 결제와 신청 사유를 입력해 주세요.' },
        { status: 400 }
      );
    }

    const latestPayment = await prisma.payment.findFirst({
      where: {
        id: paymentId,
        userId: user.id,
        amount: { gt: 0 },
      },
    });

    if (!latestPayment) {
      return NextResponse.json(
        { error: '본인 결제가 아니거나 환불할 결제를 찾을 수 없습니다.' },
        { status: 404 }
      );
    }

    const refunded = await prisma.paymentCancellation.aggregate({
      where: { paymentId: latestPayment.id, status: 'SUCCEEDED' },
      _sum: { cancelAmount: true },
    });
    const refundedAmount = refunded._sum.cancelAmount ?? 0;
    const openForPayment = await prisma.refundRequest.findFirst({
      where: {
        paymentId: latestPayment.id,
        status: { in: ['REQUESTED', 'APPROVED', 'PROCESSING', 'NEEDS_REVIEW'] },
      },
      select: { id: true },
    });
    const eligibility = describeRefundPayment({
      id: latestPayment.id,
      amount: latestPayment.amount,
      plan: latestPayment.plan,
      paymentProvider: latestPayment.paymentProvider,
      hasTossPaymentKey: Boolean(latestPayment.tossPaymentKey),
      stripeSessionId: latestPayment.stripeSessionId,
      hasStripeLedger: Boolean(latestPayment.stripeInvoiceId || latestPayment.stripeSubscriptionId),
      paidAt: latestPayment.createdAt,
      refundedAmount,
      hasOpenRequest: Boolean(openForPayment),
    });
    if (!eligibility.selectable) {
      return NextResponse.json({ error: eligibility.blockedReason }, { status: 400 });
    }

    const isToss = latestPayment.paymentProvider === 'TOSS' || Boolean(latestPayment.tossPaymentKey);
    const bankName = (body.bankName || '').trim();
    const accountNumber = (body.accountNumber || '').trim();
    const accountHolder = (body.accountHolder || '').trim();
    const replyEmail = (body.replyEmail || '').trim();

    if (!isToss && (!bankName || !accountNumber || !accountHolder || !replyEmail || !replyEmail.includes('@'))) {
      return NextResponse.json(
        { error: 'Stripe 환불 신청은 은행명, 계좌번호, 예금주, 회신 이메일이 필요합니다.' },
        { status: 400 }
      );
    }

    const existingRequest = await prisma.refundRequest.findFirst({
      where: {
        userId: user.id,
        status: { in: ['REQUESTED', 'APPROVED', 'PROCESSING', 'NEEDS_REVIEW'] },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true },
    });

    if (existingRequest) {
      return NextResponse.json(
        { error: '이미 환불 신청이 접수되어 검토 중입니다.' },
        { status: 400 }
      );
    }

    const now = new Date();
    const refundLimit = subtractDays(now, REFUND_WINDOW_DAYS);
    const outOfWindow = latestPayment.createdAt < refundLimit;

    const usedPointHistory = await prisma.pointHistory.findFirst({
      where: {
        userId: user.id,
        createdAt: { gt: latestPayment.createdAt },
        change: { lt: 0 },
      },
      orderBy: { createdAt: 'desc' },
    });

    const reason = [
      outOfWindow
        ? `환불 요청 기간(${REFUND_WINDOW_DAYS}일) 초과`
        : `환불 요청 기간(${REFUND_WINDOW_DAYS}일) 이내`,
      usedPointHistory ? '결제 이후 사용 이력 있음' : '결제 이후 사용 이력 없음',
      `회신 이메일: ${replyEmail}`,
    ].join(' | ');

    const pointDeductAmount = user.points > 0 ? user.points : 0;

    await prisma.$transaction([
      prisma.refundRequest.create({
        data: {
      userId: user.id,
      paymentId: latestPayment.id,
      type: 'REFUND',
      status: 'REQUESTED',
      bankName: isToss ? null : bankName,
      accountNumber: isToss ? null : accountNumber,
      accountHolder: isToss ? null : accountHolder,
      customerReason,
      reason,
        },
      }),
      prisma.pointHistory.create({
        data: {
          userId: user.id,
          change: -pointDeductAmount,
          reason: 'REFUND_REQUEST_HOLD',
        },
      }),
      prisma.user.update({
        where: { id: user.id },
        data: { points: 0 },
      }),
    ]);

    return NextResponse.json({
      success: true,
      message: outOfWindow
        ? `결제 후 ${REFUND_WINDOW_DAYS}일이 지난 건으로 접수되었습니다. 청약철회에 해당하면 접수일부터 3영업일 이내에 환급하고, 이용 내역 검토가 필요한 건은 검토 후 금액을 확정합니다.`
        : '환불 신청이 접수되었습니다. 청약철회에 해당하면 접수일부터 3영업일 이내에 환급하고, 이용 내역 검토가 필요한 건은 검토 후 금액을 확정합니다.',
    });
  } catch (error) {
    console.error('[Refund API] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '환불 신청 처리에 실패했습니다.' },
      { status: 500 }
    );
  }
}
