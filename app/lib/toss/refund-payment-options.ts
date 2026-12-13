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
  if (plan === 'PRO') return '월간 PRO 구독';
  if (plan === 'YEARLY') return '연간 PRO 구독';
  return plan;
}

export function refundProviderLabel(provider: string): string {
  if (provider === 'TOSS') return '토스페이먼츠';
  if (provider === 'STRIPE') return 'Stripe';
  return provider;
}

/**
 * 확인된 Stripe 테스트 결제만 환불 신청에서 뺀다.
 * 테스트로 저장된 표시는 cs_test_ 체크아웃 세션뿐이다.
 * cs_live_ 가 없거나 세션·제공자가 비어 있는 인보이스 결제는 정기결제일 수 있으므로 제외하지 않는다.
 */
export function isConfirmedStripeTestPayment(input: {
  paymentProvider: string | null;
  hasTossPaymentKey: boolean;
  stripeSessionId?: string | null;
  hasStripeLedger?: boolean;
}): boolean {
  if (input.hasTossPaymentKey || input.paymentProvider === 'TOSS') return false;
  return (input.stripeSessionId ?? '').startsWith('cs_test_');
}

export const STRIPE_TEST_REFUND_BLOCK = 'Stripe 테스트 결제는 환불 신청 대상이 아닙니다.';

export function sortRefundPaymentsByLatest<T extends { paidAt: string }>(rows: T[]): T[] {
  return [...rows].sort((left, right) => Date.parse(right.paidAt) - Date.parse(left.paidAt));
}

export function selectRefundPaymentId(
  payments: Array<{ id: string; selectable: boolean }>,
  currentId: string,
): string {
  const current = payments.find((row) => row.id === currentId && row.selectable);
  if (current) return current.id;
  const selectable = payments.filter((row) => row.selectable && row.id);
  return selectable.length === 1 ? selectable[0].id : '';
}

export function describeRefundPayment(input: {
  id: string;
  amount: number;
  plan: string;
  paymentProvider: string | null;
  hasTossPaymentKey: boolean;
  stripeSessionId?: string | null;
  hasStripeLedger?: boolean;
  paidAt: Date;
  refundedAmount: number;
  hasOpenRequest: boolean;
}): RefundPaymentOption {
  const provider = input.paymentProvider === 'TOSS' || input.hasTossPaymentKey
    ? 'TOSS'
    : input.paymentProvider || 'STRIPE';
  const refundedAmount = Math.max(0, input.refundedAmount);
  const remainingAmount = Math.max(0, input.amount - refundedAmount);
  const blockedReason = isConfirmedStripeTestPayment(input)
    ? STRIPE_TEST_REFUND_BLOCK
    : remainingAmount <= 0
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
