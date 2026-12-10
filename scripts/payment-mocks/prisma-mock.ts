type MockFn = (...args: unknown[]) => unknown;

function call(name: string, args: unknown[]) {
  const mocks = (globalThis as { __paymentMocks?: Record<string, MockFn> }).__paymentMocks;
  const fn = mocks?.[name];
  if (!fn) throw new Error(`missing mock ${name}`);
  return fn(...args);
}

export const prisma = {
  user: {
    findUnique: (...args: unknown[]) => call('userFindUnique', args),
    update: (...args: unknown[]) => call('userUpdate', args),
  },
  payment: {
    findFirst: (...args: unknown[]) => call('paymentFindFirst', args),
    findUnique: (...args: unknown[]) => call('paymentFindUnique', args),
    create: (...args: unknown[]) => call('paymentCreate', args),
  },
  paymentAttempt: {
    findFirst: (...args: unknown[]) => call('attemptFindFirst', args),
    create: (...args: unknown[]) => call('attemptCreate', args),
    update: (...args: unknown[]) => call('attemptUpdate', args),
  },
  paymentAlertDispatch: {
    findUnique: (...args: unknown[]) => call('alertFindUnique', args),
    update: (...args: unknown[]) => call('alertUpdate', args),
    upsert: (...args: unknown[]) => call('alertUpsert', args),
  },
  pointHistory: {
    create: (...args: unknown[]) => call('pointCreate', args),
  },
  $transaction: (fn: (tx: unknown) => unknown) => call('transaction', [fn]),
};
