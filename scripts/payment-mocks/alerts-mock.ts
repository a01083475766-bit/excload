type MockFn = (...args: unknown[]) => unknown;

export async function notifyPaymentAlert(...args: unknown[]) {
  const mocks = (globalThis as { __paymentMocks?: Record<string, MockFn> }).__paymentMocks;
  if (!mocks?.notifyPaymentAlert) return { sent: false, reason: 'mail_config_missing' };
  return mocks.notifyPaymentAlert(...args);
}
