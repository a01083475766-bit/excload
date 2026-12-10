import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  TOSS_INVOKE_PATH,
  createTossProxyServer,
  describeTossCall,
  resetNonceCache,
  sanitizeText,
  selectKeyMaterial,
  signRequest,
} from '../services/toss-proxy/server.mjs';
import { classifyTossFailure } from '../app/lib/toss/failure-class.ts';
import {
  CARD_REGISTER_SYSTEM_MESSAGE,
  PAYMENT_UNKNOWN_MESSAGE,
  customerMessageForCharge,
} from '../app/lib/toss/messages.ts';
import { isRenewalEligible, sanitizePaymentText } from '../app/lib/toss/payment-guards.ts';
import { getTossProxyConfig, invokeTossProxy, resolveTossKeyMode } from '../app/lib/toss/proxy-client.ts';

const orderId = 'toss_user_11111111-1111-4111-8111-111111111111';

assert.throws(
  () => describeTossCall({ operation: 'lookup', orderId, url: 'https://evil.example' }),
  /url or authorization/
);
assert.throws(
  () => describeTossCall({ operation: 'issue', authKey: 'abc', customerKey: 'user', Authorization: 'Basic x' }),
  /url or authorization/
);
assert.throws(() => describeTossCall({ operation: 'cancel', orderId }), /not allowed/);
assert.throws(
  () =>
    describeTossCall({
      operation: 'charge',
      billingKey: 'billing_test_key',
      customerKey: 'user1',
      amount: 100,
      orderId,
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
      orderName: 'EXCLOAD PRO 구독',
    }),
  /amount/
);

const charge = describeTossCall({
  operation: 'charge',
  billingKey: 'billing_test_key',
  customerKey: 'user1',
  amount: 4000,
  orderId,
  idempotencyKey: '11111111-1111-4111-8111-111111111111',
  orderName: 'EXCLOAD PRO 구독',
});
assert.equal(charge.method, 'POST');
assert.ok(charge.path.startsWith('/v1/billing/'));

process.env.TOSS_PROXY_ALLOW_LIVE = 'false';
process.env.TOSS_PROXY_HMAC_LIVE = 'hmac-live';
process.env.TOSS_SECRET_KEY = 'live_sk_examplevalue000000000000';
assert.equal(selectKeyMaterial('live').error, 'live mode is disabled');
assert.equal(sanitizeText('실패 live_sk_abcdefghijklmnopqrstuv a@b.com').includes('live_sk_'), false);

const now = new Date('2026-12-08T00:00:00.000Z');
assert.equal(
  isRenewalEligible({
    plan: 'PRO',
    hasBillingKey: true,
    cancelAtPeriodEnd: false,
    subscriptionStatus: 'active',
    nextBillingDate: null,
    hasCompletedTossPayment: true,
    now,
  }),
  false
);
assert.equal(
  isRenewalEligible({
    plan: 'YEARLY',
    hasBillingKey: true,
    cancelAtPeriodEnd: false,
    subscriptionStatus: 'active',
    nextBillingDate: new Date('2027-12-01T00:00:00.000Z'),
    hasCompletedTossPayment: true,
    now,
  }),
  false
);
assert.equal(
  isRenewalEligible({
    plan: 'PRO',
    hasBillingKey: true,
    cancelAtPeriodEnd: false,
    subscriptionStatus: 'active',
    nextBillingDate: new Date('2026-12-01T00:00:00.000Z'),
    hasCompletedTossPayment: false,
    now,
  }),
  false
);
assert.equal(
  isRenewalEligible({
    plan: 'PRO',
    hasBillingKey: true,
    cancelAtPeriodEnd: false,
    subscriptionStatus: 'active',
    nextBillingDate: new Date('2026-12-01T00:00:00.000Z'),
    hasCompletedTossPayment: true,
    now,
  }),
  true
);

assert.equal(classifyTossFailure('API_KEY_ACCESS_DENIED'), 'system');
assert.equal(classifyTossFailure('REJECT_CARD_COMPANY'), 'customer');
assert.equal(classifyTossFailure('PROXY_UNAVAILABLE'), 'system');
assert.ok(CARD_REGISTER_SYSTEM_MESSAGE.includes('카드 등록을 완료하지 못했습니다'));
assert.equal(customerMessageForCharge({ uncertain: true }), PAYMENT_UNKNOWN_MESSAGE);
assert.equal(sanitizePaymentText('live_sk_abcdefghijklmnopqrstuv blocked'), '[secret] blocked');

assert.equal(resolveTossKeyMode({ VERCEL_ENV: 'preview' }), 'test');
assert.equal(resolveTossKeyMode({ VERCEL_ENV: 'production' }), 'disabled');
assert.equal(resolveTossKeyMode({ VERCEL_ENV: 'production', TOSS_PAYMENTS_MODE: 'live' }), 'live');
assert.equal(resolveTossKeyMode({ VERCEL_ENV: 'preview', TOSS_PAYMENTS_MODE: 'live' }), 'disabled');
assert.equal(
  getTossProxyConfig({
    VERCEL_ENV: 'preview',
    TOSS_PROXY_BASE_URL: 'https://pay-proxy.test',
    TOSS_PROXY_HMAC_LIVE: 'live-secret',
  }).ok,
  false
);
assert.equal(
  getTossProxyConfig({
    VERCEL_ENV: 'production',
    TOSS_PROXY_BASE_URL: 'https://pay-proxy.test',
    TOSS_PROXY_HMAC_LIVE: 'live-secret',
  }).ok,
  false
);

const transport = async (url, init) => {
  assert.equal(String(url).startsWith('https://pay-proxy.test/internal/toss/invoke'), true);
  assert.equal(String(url).includes('tosspayments.com'), false);
  assert.equal(init.headers['x-excload-proxy-key-id'], 'test');
  assert.equal(init.headers.Authorization, undefined);
  return new Response(JSON.stringify({ ok: true, httpStatus: 200, status: 'DONE', paymentKey: 'pay_1', totalAmount: 4000 }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
const proxied = await invokeTossProxy(
  'charge',
  { orderId, amount: 4000 },
  {
    transport,
    env: {
      VERCEL_ENV: 'preview',
      TOSS_PROXY_BASE_URL: 'https://pay-proxy.test',
      TOSS_PROXY_HMAC_TEST: 'hmac-test',
    },
  }
);
assert.equal(proxied.ok, true);

const down = await invokeTossProxy('lookup', { orderId }, {
  transport: async () => {
    throw new Error('connect ECONNREFUSED');
  },
  env: {
    VERCEL_ENV: 'preview',
    TOSS_PROXY_BASE_URL: 'https://pay-proxy.test',
    TOSS_PROXY_HMAC_TEST: 'hmac-test',
  },
});
assert.equal(down.uncertain, true);
assert.equal(down.code, 'PROXY_UNAVAILABLE');

process.env.TOSS_PROXY_HMAC_TEST = 'hmac-test';
process.env.TOSS_SECRET_KEY_TEST = 'test_sk_examplevalue000000000000';
resetNonceCache();
const fetchImpl = async (url) => {
  fetchImpl.calls.push(String(url));
  return new Response(JSON.stringify({ status: 'DONE', paymentKey: 'pay_test', orderId, totalAmount: 4000 }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
fetchImpl.calls = [];
const proxy = createTossProxyServer({ fetchImpl });
await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
const address = proxy.address();
const port = typeof address === 'object' && address ? address.port : 0;
const body = JSON.stringify({ operation: 'lookup', orderId });
const nonce = randomUUID();
const timestamp = new Date().toISOString();
const signature = signRequest({
  secret: 'hmac-test',
  timestamp,
  nonce,
  method: 'POST',
  path: TOSS_INVOKE_PATH,
  body,
});
const send = () =>
  fetch(`http://127.0.0.1:${port}${TOSS_INVOKE_PATH}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-excload-proxy-key-id': 'test',
      'x-excload-proxy-timestamp': timestamp,
      'x-excload-proxy-nonce': nonce,
      'x-excload-proxy-signature': signature,
    },
    body,
  });
const first = await send();
const second = await send();
assert.equal(first.status, 200);
assert.equal(second.status, 401);
assert.equal(fetchImpl.calls.length, 1);
assert.equal(fetchImpl.calls[0].startsWith('https://api.tosspayments.com/v1/payments/orders/'), true);
await new Promise((resolve) => proxy.close(resolve));

console.log('payment self-check passed');
