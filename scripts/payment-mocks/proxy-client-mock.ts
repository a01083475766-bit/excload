type MockFn = (...args: unknown[]) => unknown;

export async function invokeTossProxy(...args: unknown[]) {
  const mocks = (globalThis as { __paymentMocks?: Record<string, MockFn> }).__paymentMocks;
  if (!mocks?.invokeTossProxy) throw new Error('missing mock invokeTossProxy');
  return mocks.invokeTossProxy(...args);
}
