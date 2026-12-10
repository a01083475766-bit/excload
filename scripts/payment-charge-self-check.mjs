import assert from 'node:assert/strict';

process.env.PAYMENT_SELF_CHECK_MOCK = '1';

const calls = [];
function fn(name) {
  const impl = (...args) => {
    calls.push({ name, args });
    return impl.impl(...args);
  };
  impl.impl = () => undefined;
  return impl;
}

const user = {
  id: 'user1',
  email: 'member@example.com',
  name: '회원',
  plan: 'FREE',
  points: 0,
  tossBillingKey: 'billing_test_key',
  pendingPlan: null,
  pendingPlanApplyAt: null,
  cancelAtPeriodEnd: false,
  subscriptionStatus: 'active',
  nextPointDate: null,
};

globalThis.__paymentMocks = {
  userFindUnique: fn('userFindUnique'),
  userUpdate: fn('userUpdate'),
  paymentFindFirst: fn('paymentFindFirst'),
  paymentFindUnique: fn('paymentFindUnique'),
  paymentCreate: fn('paymentCreate'),
  attemptFindFirst: fn('attemptFindFirst'),
  attemptCreate: fn('attemptCreate'),
  attemptUpdate: fn('attemptUpdate'),
  pointCreate: fn('pointCreate'),
  transaction: fn('transaction'),
  invokeTossProxy: fn('invokeTossProxy'),
  notifyPaymentAlert: fn('notifyPaymentAlert'),
};

const { executeTossBillingCharge } = await import('../app/lib/toss/execute-billing-charge.ts');
const { PAYMENT_UNKNOWN_MESSAGE } = await import('../app/lib/toss/messages.ts');
const { applyGraceExpiryIfNeeded, recordPaymentFailure } = await import('../app/lib/subscription/payment-failure.ts');

function reset(userRow = user) {
  calls.length = 0;
  globalThis.__paymentMocks.userFindUnique.impl = async () => userRow;
  globalThis.__paymentMocks.attemptFindFirst.impl = async () => null;
  globalThis.__paymentMocks.attemptCreate.impl = async ({ data }) => ({
    id: 'attempt-1',
    reconcileCount: 0,
    tossPaymentKey: null,
    ...data,
  });
  globalThis.__paymentMocks.attemptUpdate.impl = async () => ({});
  globalThis.__paymentMocks.paymentFindUnique.impl = async () => null;
  globalThis.__paymentMocks.paymentCreate.impl = async () => ({ id: 'payment-1' });
  globalThis.__paymentMocks.pointCreate.impl = async () => ({});
  globalThis.__paymentMocks.notifyPaymentAlert.impl = async () => ({ sent: false });
  globalThis.__paymentMocks.transaction.impl = async (work) =>
    work({
      payment: {
        findUnique: globalThis.__paymentMocks.paymentFindUnique,
        create: globalThis.__paymentMocks.paymentCreate,
      },
      user: {
        findUnique: async () => ({ points: 0 }),
        update: globalThis.__paymentMocks.userUpdate,
      },
      pointHistory: { create: globalThis.__paymentMocks.pointCreate },
    });
}

reset();
globalThis.__paymentMocks.invokeTossProxy.impl = async (operation) => {
  const count = calls.filter((item) => item.name === 'invokeTossProxy' && item.args[0] === operation).length;
  if (operation === 'charge' && count === 1) {
    return {
      ok: false, httpStatus: 0, code: 'PROXY_UNAVAILABLE', message: '', uncertain: true,
      status: '', paymentKey: '', billingKey: '', orderId: '', totalAmount: null,
    };
  }
  if (operation === 'lookup') {
    return {
      ok: false, httpStatus: 404, code: 'NOT_FOUND_PAYMENT', message: '', uncertain: false,
      status: '', paymentKey: '', billingKey: '', orderId: '', totalAmount: null,
    };
  }
  return {
    ok: true, httpStatus: 200, code: '', message: '', uncertain: false,
    status: 'DONE', paymentKey: 'pay_1', billingKey: '', orderId: 'kept', totalAmount: 4000,
  };
};
const first = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
assert.equal(first.ok, true);
const chargeCalls = calls.filter((item) => item.name === 'invokeTossProxy' && item.args[0] === 'charge');
assert.equal(chargeCalls.length, 2);
assert.equal(chargeCalls[0].args[1].orderId, chargeCalls[1].args[1].orderId);
assert.equal(chargeCalls[0].args[1].idempotencyKey, chargeCalls[1].args[1].idempotencyKey);
assert.equal(chargeCalls[0].args[1].amount, 4000);
assert.equal(calls.filter((item) => item.name === 'paymentCreate').length, 1);
assert.equal(calls.filter((item) => item.name === 'pointCreate').length, 1);

reset();
globalThis.__paymentMocks.attemptFindFirst.impl = async () => ({
  id: 'attempt-1',
  userId: 'user1',
  orderId: 'toss_user1_existing',
  idempotencyKey: '11111111-1111-4111-8111-111111111111',
  plan: 'PRO',
  resultingPlan: 'PRO',
  amount: 4000,
  scheduledNextPointDate: new Date('2027-01-01T00:00:00.000Z'),
  scheduledNextBillingDate: new Date('2027-01-01T00:00:00.000Z'),
  createdAt: new Date(),
  reconcileCount: 0,
  status: 'NEEDS_REVIEW',
  tossPaymentKey: null,
});
globalThis.__paymentMocks.paymentFindUnique.impl = async () => ({ id: 'payment-1' });
globalThis.__paymentMocks.invokeTossProxy.impl = async () => ({
  ok: true, httpStatus: 200, code: '', message: '', uncertain: false,
  status: 'DONE', paymentKey: 'pay_1', billingKey: '', orderId: 'toss_user1_existing', totalAmount: 4000,
});
const second = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
assert.equal(second.ok, true);
assert.equal(calls.some((item) => item.name === 'invokeTossProxy' && item.args[0] === 'lookup'), true);
assert.equal(calls.some((item) => item.name === 'paymentCreate'), false);
assert.equal(calls.some((item) => item.name === 'pointCreate'), false);

reset();
globalThis.__paymentMocks.attemptFindFirst.impl = async () => ({
  id: 'attempt-1',
  userId: 'user1',
  orderId: 'toss_user1_existing',
  idempotencyKey: '11111111-1111-4111-8111-111111111111',
  plan: 'PRO',
  resultingPlan: 'PRO',
  amount: 4000,
  scheduledNextPointDate: new Date('2027-01-01T00:00:00.000Z'),
  scheduledNextBillingDate: new Date('2027-01-01T00:00:00.000Z'),
  createdAt: new Date(),
  reconcileCount: 1,
  status: 'NEEDS_REVIEW',
  tossPaymentKey: null,
});
globalThis.__paymentMocks.invokeTossProxy.impl = async () => ({
  ok: false, httpStatus: 0, code: 'PROXY_UNAVAILABLE', message: '', uncertain: true,
  status: '', paymentKey: '', billingKey: '', orderId: '', totalAmount: null,
});
const third = await executeTossBillingCharge({ userId: 'user1', planType: 'PRO' });
assert.equal(third.ok, false);
assert.equal(third.error, PAYMENT_UNKNOWN_MESSAGE);
assert.equal(calls.some((item) => item.name === 'invokeTossProxy' && item.args[0] === 'charge'), false);

reset({ ...user, plan: 'PRO', nextPointDate: null, nextBillingDate: null });
const renewal = await executeTossBillingCharge({ userId: 'user1', isRenewal: true, attemptType: 'RENEWAL' });
assert.equal(renewal.ok, false);
assert.equal(renewal.code, 'RENEWAL_NOT_DUE');

reset({
  ...user,
  plan: 'YEARLY',
  nextPointDate: new Date('2026-12-01T00:00:00.000Z'),
  nextBillingDate: new Date('2027-12-01T00:00:00.000Z'),
});
const yearlyFromPointDate = await executeTossBillingCharge({ userId: 'user1', isRenewal: true, attemptType: 'RENEWAL' });
assert.equal(yearlyFromPointDate.ok, false);
assert.equal(yearlyFromPointDate.code, 'RENEWAL_NOT_DUE');
assert.equal(calls.some((item) => item.name === 'invokeTossProxy'), false);

globalThis.__paymentMocks.userFindUnique.impl = async () => ({
  id: 'user-1',
  subscriptionStatus: 'past_due',
  gracePeriodUntil: new Date(Date.now() - 1000),
  paymentFailureClass: 'system',
});
assert.equal(await applyGraceExpiryIfNeeded('user-1'), false);
assert.equal(calls.some((item) => item.name === 'userUpdate'), false);

calls.length = 0;
globalThis.__paymentMocks.userFindUnique.impl = async () => ({
  subscriptionStatus: 'active',
  gracePeriodUntil: null,
  paymentRetryCount: 0,
});
globalThis.__paymentMocks.userUpdate.impl = async () => ({});
await recordPaymentFailure('user-1', 'IP 차단', 'API_KEY_ACCESS_DENIED', 'system');
const update = calls.find((item) => item.name === 'userUpdate');
assert.equal(update.args[0].data.paymentFailureClass, 'system');
assert.equal(update.args[0].data.subscriptionStatus, undefined);
assert.equal(update.args[0].data.gracePeriodUntil, undefined);

console.log('payment charge self-check passed');
