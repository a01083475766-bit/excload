import { describe, expect, it } from 'vitest';
import {
  describeRefundPayment,
  isConfirmedStripeTestPayment,
  refundAccessEndsAt,
  selectRefundPaymentId,
  sortRefundPaymentsByLatest,
} from '../refund-payment-options';

const paidAt = new Date('2026-12-10T10:24:27.856Z');
const duringPeriod = new Date('2026-12-14T00:00:00Z');

describe('describeRefundPayment', () => {
  it('토스 카드 결제를 선택 가능한 환불 대상으로 표시한다', () => {
    const option = describeRefundPayment({
      id: 'pay-1',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'TOSS',
      hasTossPaymentKey: true,
      paidAt,
      refundedAmount: 0,
      hasOpenRequest: false,
      now: duringPeriod,
    });
    expect(option.planLabel).toBe('월간 PRO 구독');
    expect(option.provider).toBe('TOSS');
    expect(option.providerLabel).toBe('토스페이먼츠');
    expect(option.remainingAmount).toBe(4000);
    expect(option.selectable).toBe(true);
  });

  it('전액 환불된 결제와 처리 중인 신청은 다시 선택하지 못한다', () => {
    const refunded = describeRefundPayment({
      id: 'pay-2',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'TOSS',
      hasTossPaymentKey: false,
      paidAt,
      refundedAmount: 4000,
      hasOpenRequest: false,
      now: duringPeriod,
    });
    const pending = describeRefundPayment({
      id: 'pay-3',
      amount: 40000,
      plan: 'YEARLY',
      paymentProvider: 'STRIPE',
      hasTossPaymentKey: false,
      stripeSessionId: 'cs_live_123',
      hasStripeLedger: true,
      paidAt,
      refundedAmount: 10000,
      hasOpenRequest: true,
      now: duringPeriod,
    });
    expect(refunded.selectable).toBe(false);
    expect(refunded.blockedReason).toContain('전액 환불');
    expect(pending.selectable).toBe(false);
    expect(pending.remainingAmount).toBe(30000);
    expect(pending.provider).toBe('STRIPE');
  });

  it('결제 키가 있으면 제공자가 비어 있어도 토스로 판별한다', () => {
    const option = describeRefundPayment({
      id: 'pay-4',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: null,
      hasTossPaymentKey: true,
      paidAt,
      refundedAmount: 0,
      hasOpenRequest: false,
      now: duringPeriod,
    });
    expect(option.provider).toBe('TOSS');
  });

  it('cs_test_ 세션만 제외하고 세션 없는 Stripe 인보이스는 남긴다', () => {
    expect(isConfirmedStripeTestPayment({
      paymentProvider: 'STRIPE',
      hasTossPaymentKey: false,
      stripeSessionId: 'cs_test_123',
      hasStripeLedger: true,
    })).toBe(true);
    expect(isConfirmedStripeTestPayment({
      paymentProvider: null,
      hasTossPaymentKey: false,
      stripeSessionId: null,
      hasStripeLedger: true,
    })).toBe(false);
    expect(isConfirmedStripeTestPayment({
      paymentProvider: 'STRIPE',
      hasTossPaymentKey: false,
      stripeSessionId: null,
      hasStripeLedger: true,
    })).toBe(false);
    const live = describeRefundPayment({
      id: 'pay-live',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'STRIPE',
      hasTossPaymentKey: false,
      stripeSessionId: 'cs_live_123',
      hasStripeLedger: true,
      paidAt,
      refundedAmount: 0,
      hasOpenRequest: false,
      now: duringPeriod,
    });
    const invoiceOnly = describeRefundPayment({
      id: 'pay-invoice',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: null,
      hasTossPaymentKey: false,
      stripeSessionId: null,
      hasStripeLedger: true,
      paidAt,
      refundedAmount: 0,
      hasOpenRequest: false,
      now: duringPeriod,
    });
    const testSession = describeRefundPayment({
      id: 'pay-test',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'STRIPE',
      hasTossPaymentKey: false,
      stripeSessionId: 'cs_test_123',
      hasStripeLedger: true,
      paidAt,
      refundedAmount: 0,
      hasOpenRequest: false,
      now: duringPeriod,
    });
    expect(live.selectable).toBe(true);
    expect(live.providerLabel).toBe('Stripe');
    expect(invoiceOnly.selectable).toBe(true);
    expect(invoiceOnly.provider).toBe('STRIPE');
    expect(testSession.selectable).toBe(false);
    expect(testSession.blockedReason).toContain('Stripe 테스트');
  });

  it('환불 대상이 한 건이면 그 결제를 선택하고 최신순으로 정렬한다', () => {
    const rows = sortRefundPaymentsByLatest([
      { id: 'old', paidAt: '2026-05-14T00:00:00.000Z', selectable: true },
      { id: 'new', paidAt: '2026-12-14T00:00:00.000Z', selectable: true },
    ]);
    expect(rows.map((row) => row.id)).toEqual(['new', 'old']);
    expect(selectRefundPaymentId([{ id: 'toss-4000', selectable: true }], '')).toBe('toss-4000');
    expect(selectRefundPaymentId(rows, '')).toBe('');
  });

  it('월간·연간 이용 기간이 남아 있을 때만 신청할 수 있고 종료 시각에는 제외한다', () => {
    const monthlyStart = new Date('2026-11-14T00:00:00.000Z');
    const monthlyEnd = refundAccessEndsAt('PRO', monthlyStart);
    expect(monthlyEnd?.toISOString()).toBe('2026-12-14T00:00:00.000Z');
    const openMonthly = describeRefundPayment({
      id: 'month-open',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'TOSS',
      hasTossPaymentKey: true,
      paidAt: monthlyStart,
      refundedAmount: 0,
      hasOpenRequest: false,
      now: new Date(monthlyEnd!.getTime() - 1),
    });
    const closedMonthly = describeRefundPayment({
      ...openMonthly,
      id: 'month-closed',
      paidAt: monthlyStart,
      refundedAmount: 0,
      hasOpenRequest: false,
      paymentProvider: 'TOSS',
      hasTossPaymentKey: true,
      plan: 'PRO',
      amount: 4000,
      now: monthlyEnd!,
    });
    expect(openMonthly.selectable).toBe(true);
    expect(openMonthly.accessEndsAt).toBe(monthlyEnd?.toISOString());
    expect(closedMonthly.selectable).toBe(false);
    expect(closedMonthly.blockedReason).toContain('이용 기간이 종료');

    const yearlyStart = new Date('2025-12-14T00:00:00.000Z');
    const yearlyEnd = refundAccessEndsAt('YEARLY', yearlyStart);
    expect(yearlyEnd?.toISOString()).toBe('2026-12-14T00:00:00.000Z');
    expect(describeRefundPayment({
      id: 'year-open',
      amount: 40000,
      plan: 'YEARLY',
      paymentProvider: 'TOSS',
      hasTossPaymentKey: true,
      paidAt: yearlyStart,
      refundedAmount: 0,
      hasOpenRequest: false,
      now: new Date(yearlyEnd!.getTime() - 1),
    }).selectable).toBe(true);
    expect(describeRefundPayment({
      id: 'year-closed',
      amount: 40000,
      plan: 'YEARLY',
      paymentProvider: 'TOSS',
      hasTossPaymentKey: true,
      paidAt: yearlyStart,
      refundedAmount: 0,
      hasOpenRequest: false,
      now: yearlyEnd!,
    }).selectable).toBe(false);
  });

  it('구독 취소 예약이나 남은 사용량과 관계없이 그 결제의 기간만 본다', () => {
    const stillOpen = describeRefundPayment({
      id: 'reserved',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'TOSS',
      hasTossPaymentKey: true,
      paidAt: new Date('2026-12-01T00:00:00.000Z'),
      refundedAmount: 0,
      hasOpenRequest: false,
      now: duringPeriod,
    });
    const expiredWithBalance = describeRefundPayment({
      id: 'expired',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'TOSS',
      hasTossPaymentKey: true,
      paidAt: new Date('2026-10-01T00:00:00.000Z'),
      refundedAmount: 0,
      hasOpenRequest: false,
      now: duringPeriod,
    });
    expect(stillOpen.selectable).toBe(true);
    expect(expiredWithBalance.selectable).toBe(false);
    const listed = [expiredWithBalance, stillOpen].filter((row) => row.selectable);
    expect(listed.map((row) => row.id)).toEqual(['reserved']);
  });

  it('전액 환불은 막고 부분 환불 후 잔액이 있으면 다시 신청할 수 있다', () => {
    const partial = describeRefundPayment({
      id: 'partial',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'TOSS',
      hasTossPaymentKey: true,
      paidAt,
      refundedAmount: 1000,
      hasOpenRequest: false,
      now: duringPeriod,
    });
    const full = describeRefundPayment({
      ...partial,
      id: 'full',
      paidAt,
      refundedAmount: 4000,
      hasOpenRequest: false,
      now: duringPeriod,
      plan: 'PRO',
      amount: 4000,
      paymentProvider: 'TOSS',
      hasTossPaymentKey: true,
    });
    expect(partial.selectable).toBe(true);
    expect(partial.refundedAmount).toBe(1000);
    expect(partial.remainingAmount).toBe(3000);
    expect(full.selectable).toBe(false);
    expect(full.blockedReason).toContain('전액 환불');
  });

  it('같은 결제의 환불 검토 중에는 다시 선택하지 못한다', () => {
    const option = describeRefundPayment({
      id: 'reviewing',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'TOSS',
      hasTossPaymentKey: true,
      paidAt,
      refundedAmount: 0,
      hasOpenRequest: true,
      now: duringPeriod,
    });
    expect(option.selectable).toBe(false);
    expect(option.blockedReason).toContain('처리 중');
  });

  it('이용 기간을 알 수 없는 과거 Stripe 결제는 기간이 계산되는 결제와 달리 제외한다', () => {
    const unknown = describeRefundPayment({
      id: 'stripe-unknown',
      amount: 4000,
      plan: '',
      paymentProvider: null,
      hasTossPaymentKey: false,
      stripeSessionId: null,
      hasStripeLedger: true,
      paidAt: duringPeriod,
      refundedAmount: 0,
      hasOpenRequest: false,
      now: duringPeriod,
    });
    const ended = describeRefundPayment({
      id: 'stripe-ended',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: null,
      hasTossPaymentKey: false,
      hasStripeLedger: true,
      paidAt: new Date('2026-04-14T00:00:00.000Z'),
      refundedAmount: 0,
      hasOpenRequest: false,
      now: duringPeriod,
    });
    expect(unknown.selectable).toBe(false);
    expect(unknown.blockedReason).toContain('이용 기간을 확인');
    expect(ended.selectable).toBe(false);
    expect(ended.blockedReason).toContain('이용 기간이 종료');
  });

  it('신청 가능 결제가 없으면 선택하지 않고 여러 건이면 자동 선택하지 않는다', () => {
    const none = [describeRefundPayment({
      id: 'ended',
      amount: 4000,
      plan: 'PRO',
      paymentProvider: 'TOSS',
      hasTossPaymentKey: true,
      paidAt: new Date('2026-04-14T00:00:00.000Z'),
      refundedAmount: 0,
      hasOpenRequest: false,
      now: duringPeriod,
    })].filter((row) => row.selectable);
    expect(none).toHaveLength(0);
    expect(selectRefundPaymentId(none, '')).toBe('');
    const many = sortRefundPaymentsByLatest([
      describeRefundPayment({
        id: 'older',
        amount: 4000,
        plan: 'PRO',
        paymentProvider: 'TOSS',
        hasTossPaymentKey: true,
        paidAt: new Date('2026-12-01T00:00:00.000Z'),
        refundedAmount: 0,
        hasOpenRequest: false,
        now: duringPeriod,
      }),
      describeRefundPayment({
        id: 'newer',
        amount: 40000,
        plan: 'YEARLY',
        paymentProvider: 'TOSS',
        hasTossPaymentKey: true,
        paidAt: new Date('2026-12-10T00:00:00.000Z'),
        refundedAmount: 0,
        hasOpenRequest: false,
        now: duringPeriod,
      }),
    ]).filter((row) => row.selectable);
    expect(many.map((row) => row.id)).toEqual(['newer', 'older']);
    expect(selectRefundPaymentId(many, '')).toBe('');
  });
});
