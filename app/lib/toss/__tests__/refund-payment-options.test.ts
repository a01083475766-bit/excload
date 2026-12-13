import { describe, expect, it } from 'vitest';
import {
  describeRefundPayment,
  isConfirmedStripeTestPayment,
  selectRefundPaymentId,
  sortRefundPaymentsByLatest,
} from '../refund-payment-options';

const paidAt = new Date('2026-12-10T10:24:27.856Z');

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
});
