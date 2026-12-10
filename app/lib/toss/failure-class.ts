const SYSTEM_CODES = new Set([
  'API_KEY_ACCESS_DENIED',
  'UNAUTHORIZED_KEY',
  'FORBIDDEN_REQUEST',
  'INVALID_API_KEY',
  'NOT_FOUND_MERCHANT',
  'PROXY_UNAVAILABLE',
  'PROXY_AUTH_FAILED',
  'PROXY_NOT_CONFIGURED',
  'LIVE_PAYMENTS_DISABLED',
  'DB_COMMIT_FAILED',
  'PAYMENT_MISMATCH',
  'BILLING_KEY_KEY_MISSING',
  'BILLING_KEY_DECRYPT_FAILED',
]);

const CUSTOMER_CODES = new Set([
  'REJECT_CARD_COMPANY',
  'REJECT_CARD_PAYMENT',
  'INVALID_STOPPED_CARD',
  'INVALID_CARD_EXPIRATION',
  'INVALID_CARD_NUMBER',
  'INVALID_CARD_PASSWORD',
  'INVALID_CARD_IDENTITY',
  'NOT_SUPPORTED_INSTALLMENT_PLAN_CARD_OR_EASY_PAY',
  'NOT_SUPPORTED_MONTHLY_INSTALLMENT_PLAN',
  'EXCEED_MAX_DAILY_PAYMENT_COUNT',
  'EXCEED_MAX_PAYMENT_AMOUNT',
  'CARD_PROCESSING_ERROR',
  'USER_CANCEL',
]);

export type PaymentFailureClass = 'customer' | 'system';

export function classifyTossFailure(code?: string | null, message?: string | null): PaymentFailureClass {
  const normalized = (code || '').trim();
  if (!normalized) return 'system';
  if (SYSTEM_CODES.has(normalized) || normalized.startsWith('PROXY_')) return 'system';
  if (normalized === 'FAILED_PAYMENT_INTERNAL_SYSTEM_PROCESSING') {
    if (message && /한도|비밀번호|카드|잔액|정지/.test(message)) return 'customer';
    return 'system';
  }
  if (CUSTOMER_CODES.has(normalized) || normalized.startsWith('REJECT_') || normalized.includes('CARD')) {
    return 'customer';
  }
  return 'system';
}

export function isIpBlock(code?: string | null): boolean {
  return code === 'API_KEY_ACCESS_DENIED';
}

export function isSecretAuthError(code?: string | null): boolean {
  return code === 'UNAUTHORIZED_KEY' || code === 'INVALID_API_KEY' || code === 'FORBIDDEN_REQUEST';
}
