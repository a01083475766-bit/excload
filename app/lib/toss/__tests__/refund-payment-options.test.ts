import { describe, expect, it } from 'vitest';
import { describeRefundPayment } from '../refund-payment-options';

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
    expect(option.planLabel).toBe('월간 PRO');
    expect(option.provider).toBe('TOSS');
    expect(option.providerLabel).toBe('토스페이먼츠 카드결제');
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
});
