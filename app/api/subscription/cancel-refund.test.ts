import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { getServerSession, prisma } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    subscription: { updateMany: vi.fn(), findFirst: vi.fn() },
    payment: { findFirst: vi.fn() },
    refundRequest: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    pointHistory: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    paymentCancellation: { findFirst: vi.fn(), aggregate: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('next-auth', () => ({ getServerSession }));
vi.mock('@/app/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/app/lib/prisma', () => ({ prisma }));
vi.mock('@/app/lib/admin-auth', () => ({
  isAdminEmail: (email: string | null | undefined) => email === 'admin@example.com',
}));

import { POST as cancelReservation } from '@/app/api/subscription/cancel-reservation/route';
import { POST as requestRefund } from '@/app/api/stripe/request-refund/route';
import { PATCH as reviewRefund } from '@/app/api/akman/refund-requests/route';
import { DELETE as deleteCard } from '@/app/api/toss/card/route';
import { reactivateWithdrawnUser, softWithdrawUserAccount } from '@/app/lib/account-withdrawal';

function jsonRequest(url: string, body: unknown) {
  return new NextRequest(url, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('cancel, refund, card, and withdrawal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.STRIPE_SECRET_KEY;
    prisma.$transaction.mockImplementation(async (ops: unknown) => {
      if (typeof ops === 'function') {
        return ops({
          refundRequest: prisma.refundRequest,
          pointHistory: prisma.pointHistory,
          user: prisma.user,
          paymentCancellation: prisma.paymentCancellation,
        });
      }
      return Promise.all(ops as Promise<unknown>[]);
    });
    prisma.user.update.mockResolvedValue({});
    prisma.refundRequest.create.mockResolvedValue({ id: 'refund-1' });
    prisma.refundRequest.update.mockImplementation(async ({ data }) => ({ id: 'refund-1', ...data }));
    prisma.pointHistory.create.mockResolvedValue({ id: 'point-1' });
    prisma.subscription.updateMany.mockResolvedValue({ count: 0 });
    prisma.paymentCancellation.aggregate.mockResolvedValue({ _sum: { cancelAmount: 0 } });
  });

  it('schedules monthly and yearly cancellation without changing the paid period', async () => {
    for (const plan of ['PRO', 'YEARLY']) {
      getServerSession.mockResolvedValue({ user: { email: 'member@example.com' } });
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1', plan });
      const response = await cancelReservation(
        jsonRequest('http://localhost/api/subscription/cancel-reservation', { action: 'cancel' })
      );
      expect(response.status).toBe(200);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { cancelAtPeriodEnd: true, pendingPlan: null, pendingPlanApplyAt: null },
      });
    }
  });

  it('withdraws a scheduled cancellation and still does not change the plan', async () => {
    getServerSession.mockResolvedValue({ user: { email: 'member@example.com' } });
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', plan: 'YEARLY' });
    const response = await cancelReservation(
      jsonRequest('http://localhost/api/subscription/cancel-reservation', { action: 'resume' })
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.cancelAtPeriodEnd).toBe(false);
    expect(prisma.user.update.mock.calls[0][0].data).toEqual({ cancelAtPeriodEnd: false });
  });

  it('refuses to withdraw a cancellation after the paid period has ended', async () => {
    getServerSession.mockResolvedValue({ user: { email: 'member@example.com' } });
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      plan: 'YEARLY',
      cancelAtPeriodEnd: true,
      nextBillingDate: new Date(Date.now() - 60_000),
    });
    prisma.subscription.findFirst.mockResolvedValue(null);
    prisma.pointHistory.findMany.mockResolvedValue([]);
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    const response = await cancelReservation(
      jsonRequest('http://localhost/api/subscription/cancel-reservation', { action: 'resume' })
    );
    expect(response.status).toBe(400);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.user.updateMany).toHaveBeenCalled();
  });

  it('holds the member points on a refund request and rejects a second open request', async () => {
    getServerSession.mockResolvedValue({ user: { email: 'member@example.com' } });
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'member@example.com',
      plan: 'PRO',
      points: 80000,
    });
    prisma.payment.findFirst.mockResolvedValue({
      id: 'pay-1',
      createdAt: new Date(),
      amount: 4000,
      plan: 'PRO',
      userId: 'user-1',
      paymentProvider: 'TOSS',
      tossPaymentKey: 'pay_key',
    });
    prisma.refundRequest.findFirst.mockResolvedValueOnce(null);
    prisma.pointHistory.findFirst.mockResolvedValue(null);
    const response = await requestRefund(
      jsonRequest('http://localhost/api/stripe/request-refund', {
        userId: 'other-user',
        paymentId: 'pay-1',
        customerReason: '결제 취소 요청',
        bankName: '은행',
        accountNumber: '1234567890',
        accountHolder: '회원',
        replyEmail: 'member@example.com',
      })
    );
    expect(response.status).toBe(200);
    expect(prisma.refundRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: 'user-1', paymentId: 'pay-1', status: 'REQUESTED' }),
      })
    );
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { points: 0 },
    });

    prisma.refundRequest.findFirst.mockResolvedValue({ id: 'refund-1', status: 'REQUESTED' });
    const duplicate = await requestRefund(
      jsonRequest('http://localhost/api/stripe/request-refund', {
        paymentId: 'pay-1',
        customerReason: '결제 취소 요청',
        bankName: '은행',
        accountNumber: '1234567890',
        accountHolder: '회원',
        replyEmail: 'member@example.com',
      })
    );
    expect(duplicate.status).toBe(400);

    prisma.payment.findFirst.mockResolvedValue(null);
    const foreign = await requestRefund(
      jsonRequest('http://localhost/api/stripe/request-refund', {
        paymentId: 'pay-other',
        customerReason: '다른 회원 결제',
      })
    );
    expect(foreign.status).toBe(404);
  });

  it('rejects a test checkout, an ended period, and a Stripe payment with no confirmable period', async () => {
    getServerSession.mockResolvedValue({ user: { email: 'member@example.com' } });
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'member@example.com',
      plan: 'PRO',
      points: 100000,
    });
    prisma.payment.findFirst.mockResolvedValue({
      id: 'pay-test',
      createdAt: new Date('2026-05-14T00:00:00Z'),
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'STRIPE',
      tossPaymentKey: null,
      stripeSessionId: 'cs_test_123',
      stripeInvoiceId: 'in_123',
      stripeSubscriptionId: 'sub_123',
    });
    prisma.refundRequest.findFirst.mockResolvedValue(null);
    const rejected = await requestRefund(
      jsonRequest('http://localhost/api/stripe/request-refund', {
        paymentId: 'pay-test',
        customerReason: '테스트 세션 환불',
        bankName: '은행',
        accountNumber: '1234567890',
        accountHolder: '회원',
        replyEmail: 'member@example.com',
      })
    );
    expect(rejected.status).toBe(400);
    expect((await rejected.json()).error).toContain('Stripe 테스트');
    expect(prisma.refundRequest.create).not.toHaveBeenCalled();

    prisma.payment.findFirst.mockResolvedValue({
      id: 'pay-invoice',
      createdAt: new Date('2026-05-14T00:00:00Z'),
      amount: 4000,
      plan: 'PRO',
      paymentProvider: null,
      tossPaymentKey: null,
      stripeSessionId: null,
      stripeInvoiceId: 'in_123',
      stripeSubscriptionId: 'sub_123',
    });
    const ended = await requestRefund(
      jsonRequest('http://localhost/api/stripe/request-refund', {
        paymentId: 'pay-invoice',
        customerReason: '기간이 끝난 정기결제',
        bankName: '은행',
        accountNumber: '1234567890',
        accountHolder: '회원',
        replyEmail: 'member@example.com',
      })
    );
    expect(ended.status).toBe(400);
    expect((await ended.json()).error).toContain('이용 기간이 종료');
    expect(prisma.refundRequest.create).not.toHaveBeenCalled();

    prisma.payment.findFirst.mockResolvedValue({
      id: 'pay-unknown',
      createdAt: new Date(),
      amount: 4000,
      plan: '',
      paymentProvider: 'STRIPE',
      tossPaymentKey: null,
      stripeSessionId: null,
      stripeInvoiceId: 'in_old',
      stripeSubscriptionId: 'sub_old',
    });
    const unknown = await requestRefund(
      jsonRequest('http://localhost/api/stripe/request-refund', {
        paymentId: 'pay-unknown',
        customerReason: '기간을 알 수 없는 결제',
        bankName: '은행',
        accountNumber: '1234567890',
        accountHolder: '회원',
        replyEmail: 'member@example.com',
      })
    );
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).error).toContain('이용 기간을 확인');
    expect(prisma.refundRequest.create).not.toHaveBeenCalled();
  });

  it('returns a system error when the refund transaction fails and does not report success', async () => {
    getServerSession.mockResolvedValue({ user: { email: 'member@example.com' } });
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'member@example.com',
      plan: 'PRO',
      points: 1000,
    });
    prisma.payment.findFirst.mockResolvedValue({
      id: 'pay-1',
      createdAt: new Date(),
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'TOSS',
      tossPaymentKey: 'pay_key',
    });
    prisma.refundRequest.findFirst.mockResolvedValue(null);
    prisma.pointHistory.findFirst.mockResolvedValue(null);
    prisma.$transaction.mockRejectedValue(new Error('db down'));
    const response = await requestRefund(
      jsonRequest('http://localhost/api/stripe/request-refund', {
        paymentId: 'pay-1',
        customerReason: '저장 실패 확인',
        bankName: '은행',
        accountNumber: '1234567890',
        accountHolder: '회원',
        replyEmail: 'member@example.com',
      })
    );
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.success).toBeUndefined();
  });

  it('lets an admin reject a refund and restore held points without changing the plan', async () => {
    getServerSession.mockResolvedValue({ user: { email: 'admin@example.com' } });
    prisma.refundRequest.findUnique.mockResolvedValue({
      id: 'refund-1',
      userId: 'user-1',
      status: 'REQUESTED',
    });
    prisma.pointHistory.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ change: -80000 });
    const response = await reviewRefund(
      jsonRequest('http://localhost/api/akman/refund-requests', {
        id: 'refund-1',
        status: 'REJECTED',
        decisionNote: '이용 내역 확인 후 환불하지 않습니다.',
      })
    );
    expect(response.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { points: { increment: 80000 } },
    });
    expect(JSON.stringify(prisma.user.update.mock.calls)).not.toContain('plan');

    prisma.pointHistory.findFirst.mockResolvedValue({ id: 'restored' });
    const second = await reviewRefund(
      jsonRequest('http://localhost/api/akman/refund-requests', {
        id: 'refund-1',
        status: 'REJECTED',
        decisionNote: '이용 내역 확인 후 환불하지 않습니다.',
      })
    );
    expect(second.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });

  it('does not reject a refund after money has already been cancelled', async () => {
    getServerSession.mockResolvedValue({ user: { email: 'admin@example.com' } });
    prisma.refundRequest.findUnique.mockResolvedValue({
      id: 'refund-1',
      userId: 'user-1',
      paymentId: 'pay-1',
      status: 'REQUESTED',
    });
    prisma.paymentCancellation.findFirst.mockResolvedValue({ id: 'cancel-1' });
    const response = await reviewRefund(
      jsonRequest('http://localhost/api/akman/refund-requests', {
        id: 'refund-1',
        action: 'reject',
        decisionNote: '이미 취소된 결제라 거절만으로 되돌리지 않습니다.',
      })
    );
    expect(response.status).toBe(409);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('does not let a member review another member refund', async () => {
    getServerSession.mockResolvedValue({ user: { email: 'member@example.com' } });
    const response = await reviewRefund(
      jsonRequest('http://localhost/api/akman/refund-requests', {
        id: 'refund-1',
        status: 'COMPLETED',
      })
    );
    expect(response.status).toBe(403);
    expect(prisma.refundRequest.update).not.toHaveBeenCalled();
  });

  it('blocks card deletion while the paid plan remains', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'user-1' } });
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      plan: 'PRO',
      tossBillingKey: 'v1.sealed',
    });
    const response = await deleteCard();
    expect(response.status).toBe(409);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('blocks withdrawal while a refund is open and stops renewal flags when withdrawal succeeds', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'member@example.com',
      deletedAt: null,
      purgeAt: null,
    });
    prisma.refundRequest.findFirst.mockResolvedValueOnce({ id: 'refund-1' });
    await expect(softWithdrawUserAccount('user-1')).rejects.toThrow(/환불 신청이 진행 중/);

    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'member@example.com',
      deletedAt: null,
      purgeAt: null,
    });
    prisma.refundRequest.findFirst.mockResolvedValue(null);
    await softWithdrawUserAccount('user-1');
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          cancelAtPeriodEnd: true,
          subscriptionStatus: 'canceled',
        }),
      })
    );
  });

  it('restores a withdrawn account without rewriting the cancellation flags', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'member@example.com',
      deletedAt: new Date(),
      purgeAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    await reactivateWithdrawnUser('user-1');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { deletedAt: null, purgeAt: null },
    });
  });
});
