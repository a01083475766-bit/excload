export const OPEN_REFUND_REQUEST_STATUSES = ['REQUESTED', 'APPROVED', 'PROCESSING', 'NEEDS_REVIEW'] as const;

export interface RefundPaymentOption {
  id: string;
  amount: number;
  plan: string;
  planLabel: string;
  provider: string;
  providerLabel: string;
  paidAt: string;
  refundedAmount: number;
  remainingAmount: number;
  selectable: boolean;
  blockedReason: string | null;
}

export function refundPlanLabel(plan: string): string {
  if (plan === 'PRO') return '월간 PRO';
  if (plan === 'YEARLY') return '연간';
  return plan;
}

export function refundProviderLabel(provider: string): string {
  if (provider === 'TOSS') return '토스페이먼츠 카드결제';
  if (provider === 'STRIPE') return 'Stripe';
  return provider;
}

export function describeRefundPayment(input: {
  id: string;
  amount: number;
  plan: string;
  paymentProvider: string | null;
  hasTossPaymentKey: boolean;
  paidAt: Date;
  refundedAmount: number;
  hasOpenRequest: boolean;
}): RefundPaymentOption {
  const provider = input.paymentProvider === 'TOSS' || input.hasTossPaymentKey
    ? 'TOSS'
    : input.paymentProvider || 'STRIPE';
  const refundedAmount = Math.max(0, input.refundedAmount);
  const remainingAmount = Math.max(0, input.amount - refundedAmount);
  const blockedReason = remainingAmount <= 0
    ? '이미 전액 환불된 결제입니다.'
    : input.hasOpenRequest
      ? '처리 중인 환불 신청이 있어 다시 신청할 수 없습니다.'
      : null;
  return {
    id: input.id,
    amount: input.amount,
    plan: input.plan,
    planLabel: refundPlanLabel(input.plan),
    provider,
    providerLabel: refundProviderLabel(provider),
    paidAt: input.paidAt.toISOString(),
    refundedAmount,
    remainingAmount,
    selectable: blockedReason === null,
    blockedReason,
  };
}
