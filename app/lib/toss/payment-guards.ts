export function sanitizePaymentText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/live_sk_[A-Za-z0-9]+/g, '[secret]')
    .replace(/test_sk_[A-Za-z0-9]+/g, '[secret]')
    .replace(/live_ck_[A-Za-z0-9]+/g, '[client-key]')
    .replace(/test_ck_[A-Za-z0-9]+/g, '[client-key]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\b\d{13,19}\b/g, '[card]')
    .replace(/billing_[A-Za-z0-9_-]{8,}/gi, '[billing]')
    .slice(0, 300);
}

export function isRenewalEligible(input: {
  plan: string;
  hasBillingKey: boolean;
  cancelAtPeriodEnd: boolean;
  subscriptionStatus: string | null | undefined;
  nextBillingDate: Date | null;
  hasCompletedTossPayment: boolean;
  now?: Date;
}): boolean {
  const now = input.now ?? new Date();
  if (input.plan !== 'PRO' && input.plan !== 'YEARLY') return false;
  if (!input.hasBillingKey) return false;
  if (input.cancelAtPeriodEnd) return false;
  if (input.subscriptionStatus === 'canceled') return false;
  if (!input.nextBillingDate) return false;
  if (input.nextBillingDate.getTime() > now.getTime()) return false;
  if (!input.hasCompletedTossPayment) return false;
  return true;
}

export function livePaymentsDisabled(env: NodeJS.ProcessEnv = process.env) {
  if (env.VERCEL_ENV === 'production') return env.TOSS_PAYMENTS_MODE !== 'live';
  return env.TOSS_PAYMENTS_MODE === 'live';
}

export function liveClientKeyOutsideProduction(env: NodeJS.ProcessEnv = process.env) {
  const key = env.NEXT_PUBLIC_TOSS_CLIENT_KEY || '';
  return env.VERCEL_ENV !== 'production' && key.startsWith('live_ck_');
}
