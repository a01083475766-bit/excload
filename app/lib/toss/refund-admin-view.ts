export const REFUND_STATUS_LABEL: Record<string, string> = {
  REQUESTED: '접수 대기',
  APPROVED: '접수 대기',
  PROCESSING: '환불 처리 중',
  PARTIAL_REFUNDED: '부분 환불 완료',
  COMPLETED: '전액 환불 완료',
  FAILED: '환불 실패',
  NEEDS_REVIEW: '환불 결과 확인 필요',
  REJECTED: '환불 거절 완료',
};

export const CLOSED_REFUND_STATUSES = new Set(['PARTIAL_REFUNDED', 'COMPLETED', 'REJECTED']);

export function refundStatusLabel(status: string): string {
  return REFUND_STATUS_LABEL[status] || status;
}

export function formatWon(amount: number): string {
  return `${Math.trunc(amount).toLocaleString('ko-KR')}원`;
}

export function parseWonInput(value: string): { ok: true; amount: number } | { ok: false; error: string } {
  const compact = value.trim().replace(/원/g, '').replace(/\s/g, '');
  if (!compact) return { ok: false, error: '환불 금액을 입력해 주세요.' };
  if (/[.]/.test(compact)) return { ok: false, error: '환불 금액은 원 단위 정수만 입력할 수 있습니다.' };
  const digits = compact.replace(/,/g, '');
  if (!/^\d+$/.test(digits)) return { ok: false, error: '환불 금액은 원 단위 정수만 입력할 수 있습니다.' };
  const amount = Number(digits);
  if (!Number.isSafeInteger(amount) || amount < 1) {
    return { ok: false, error: '환불 금액이 올바르지 않습니다.' };
  }
  return { ok: true, amount };
}

export function validatePartialAmount(
  amount: number,
  remaining: number
): { ok: true } | { ok: false; error: string } {
  if (!Number.isInteger(amount) || amount < 1) {
    return { ok: false, error: '환불 금액이 올바르지 않습니다.' };
  }
  if (amount > remaining) {
    return { ok: false, error: '카드 취소 가능 잔액보다 큰 금액은 환불할 수 없습니다.' };
  }
  if (amount === remaining) {
    return { ok: false, error: '남은 금액 전부는 전액 환불로 처리해 주세요.' };
  }
  return { ok: true };
}

export function planLabel(plan: string | null | undefined): string {
  if (plan === 'PRO') return '월간 PRO';
  if (plan === 'YEARLY') return '연간';
  if (plan === 'FREE') return 'FREE';
  return plan || '알 수 없음';
}

export function providerLabel(provider: string | null | undefined): string {
  if (provider === 'TOSS') return '토스페이먼츠';
  if (provider === 'STRIPE') return 'Stripe';
  return provider || '알 수 없음';
}

export interface RefundAttemptView {
  status: string;
  cancelAmount: number;
  balanceAmount: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  hasTransactionKey: boolean;
}

export function describeRefundFailure(input: {
  status: string;
  settlement: string | null;
  attempt: RefundAttemptView | null;
}): { category: string; detail: string; tossCalled: boolean } | null {
  if (input.status !== 'FAILED' && input.status !== 'NEEDS_REVIEW') return null;
  if (!input.attempt) {
    const partial = input.settlement === 'continue_stop' || input.settlement === 'continue_keep';
    return {
      category: '사용자 입력 오류',
      tossCalled: false,
      detail: partial
        ? '부분 환불과 이용 유지가 함께 저장됐습니다. 환불 금액이 1원 미만이라 거절되었고, 토스 취소 API는 호출되지 않았습니다.'
        : '금액 또는 입력 검증에서 거절되었습니다. 취소 원장이 없어 토스 취소 API는 호출되지 않았습니다.',
    };
  }
  const code = input.attempt.errorCode || '';
  const category = failureCategory(code, input.status);
  const tossCalled = input.attempt.hasTransactionKey || code === 'CANCEL_UNCERTAIN' || code === 'REFUND_DB_COMMIT_FAILED' || input.attempt.status === 'NEEDS_REVIEW';
  return {
    category,
    tossCalled,
    detail: input.attempt.errorMessage || '저장된 오류 메시지가 없습니다. 취소 원장 상태를 확인해 주세요.',
  };
}

function failureCategory(code: string, status: string): string {
  if (code === 'REFUND_AMOUNT_INVALID' || code === 'CUSTOMER_CONSENT_REQUIRED') return '사용자 입력 오류';
  if (code === 'CANCEL_EXCEEDS_BALANCE' || code === 'REFUND_AMOUNT_LOCKED') return '카드 취소 가능 잔액 오류';
  if (code === 'CANCEL_UNCERTAIN' || status === 'NEEDS_REVIEW') return '통신 응답 유실';
  if (code === 'REFUND_DB_COMMIT_FAILED') return 'DB 반영 실패';
  if (code === 'ALREADY_CANCELED' || code === 'ALREADY_CANCELED_PAYMENT') return '이미 취소된 결제';
  if (code === 'PROXY_UNAVAILABLE' || code === 'PROXY_NOT_CONFIGURED' || code === 'LIVE_PAYMENTS_DISABLED' || code.includes('UNAUTHORIZED')) {
    return '인증 또는 프록시 오류';
  }
  if (code) return '토스 API 오류';
  return '환불 결과 확인 필요';
}

export function hasRecordedUsage(input: {
  consumedPoints: number;
  textConvertCount: number;
  downloadCount: number;
  otherUsageCount: number;
  orderSyncBatches: number;
  shipmentUploads: number;
  courierDownloads: number;
}): boolean {
  return (
    input.consumedPoints > 0 ||
    input.textConvertCount > 0 ||
    input.downloadCount > 0 ||
    input.otherUsageCount > 0 ||
    input.orderSyncBatches > 0 ||
    input.shipmentUploads > 0 ||
    input.courierDownloads > 0
  );
}

export function appendAdminNotes(reason: string | null, notes: Array<string | null | undefined>): string | null {
  const lines = [reason?.trim() || '', ...notes.map((note) => note?.trim() || '')].filter(Boolean);
  return lines.length > 0 ? lines.join('\n') : null;
}

export interface RefundConfirmation {
  title: string;
  lines: string[];
  executeLabel: string;
  warning: string;
}

export function buildRefundConfirmation(input: {
  action: 'full' | 'partial' | 'reject';
  name: string;
  email: string;
  planLabel: string;
  originalAmount: number;
  refundedAmount: number;
  amount: number;
  endAccess: boolean;
  stopRenewal: boolean;
  heldPoints: number;
}): RefundConfirmation {
  const balance = Math.max(0, input.originalAmount - input.refundedAmount - (input.action === 'reject' ? 0 : input.amount));
  const nextPlan = input.action !== 'reject' && input.endAccess ? 'FREE' : '현재 플랜 유지';
  const usage =
    input.action === 'reject' || !input.endAccess
      ? `보류 사용량 ${input.heldPoints.toLocaleString('ko-KR')} 복구`
      : '유료 이용 종료 후 무료 사용량 정책 적용. 보류된 유료 사용량은 되돌리지 않습니다.';
  const period = input.action !== 'reject' && input.endAccess ? '유료 이용 종료' : '유료 이용 기간 유지';
  const renewal = input.action !== 'reject' && !input.stopRenewal ? '다음 정기결제 유지' : '다음 정기결제 중단';
  if (input.action === 'reject') {
    return {
      title: '환불 거절을 확정할까요?',
      executeLabel: '환불 거절 확정',
      warning: '결제는 취소되지 않습니다. 보류된 사용량만 복구합니다.',
      lines: [
        `${input.name} · ${input.email}`,
        input.planLabel,
        `최초 결제금액 ${formatWon(input.originalAmount)}`,
        `누적 환불금액 ${formatWon(input.refundedAmount)}`,
        '이번 환불금액 0원',
        `처리 후 결제 잔액 ${formatWon(input.originalAmount - input.refundedAmount)}`,
        `처리 후 회원 플랜 ${nextPlan}`,
        usage,
        period,
        '다음 정기결제는 바꾸지 않음',
      ],
    };
  }
  return {
    title: input.action === 'full' ? '전액 환불을 실행할까요?' : '부분 환불을 실행할까요?',
    executeLabel: input.action === 'full' ? `${formatWon(input.amount)} 전액 환불 실행` : `${formatWon(input.amount)} 부분 환불 실행`,
    warning: '토스 취소가 성공하면 이 화면에서 취소 금액을 되돌릴 수 없습니다.',
    lines: [
      `${input.name} · ${input.email}`,
      input.planLabel,
      `최초 결제금액 ${formatWon(input.originalAmount)}`,
      `누적 환불금액 ${formatWon(input.refundedAmount)}`,
      `이번 환불금액 ${formatWon(input.amount)}`,
      `처리 후 결제 잔액 ${formatWon(balance)}`,
      `처리 후 회원 플랜 ${nextPlan}`,
      usage,
      period,
      renewal,
    ],
  };
}
