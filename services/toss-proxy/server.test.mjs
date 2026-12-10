import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TOSS_INVOKE_PATH,
  callToss,
  createTossProxyServer,
  describeTossCall,
  forgetNonceMemory,
  resetNonceCache,
  sanitizeText,
  selectKeyMaterial,
  signRequest,
} from './server.mjs';

describe('toss proxy', () => {
  afterEach(() => {
    resetNonceCache();
    vi.unstubAllEnvs();
  });

  it('rejects caller-supplied url and authorization', () => {
    expect(() => describeTossCall({ operation: 'lookup', orderId: 'toss_user_11111111-1111-1111-1111-111111111111', url: 'https://evil.example' })).toThrow(/url or authorization/);
    expect(() => describeTossCall({ operation: 'issue', authKey: 'abc', customerKey: 'user', Authorization: 'Basic x' })).toThrow(/url or authorization/);
  });

  it('allows only issue, charge, and lookup', () => {
    const cancel = describeTossCall({
      operation: 'cancel',
      paymentKey: 'pay_test_key',
      idempotencyKey: 'refund_pay_test_key_0_1000',
      cancelReason: '고객 요청',
      cancelAmount: 1000,
    });
    expect(cancel.method).toBe('POST');
    expect(cancel.path).toBe('/v1/payments/pay_test_key/cancel');
    expect(cancel.tossBody).toEqual({ cancelReason: '고객 요청', cancelAmount: 1000 });
    const remove = describeTossCall({ operation: 'delete_billing_key', billingKey: 'billing_test_key' });
    expect(remove.method).toBe('DELETE');
    expect(remove.path).toBe('/v1/billing/billing_test_key');
    expect(() => describeTossCall({ operation: 'partial_cancel', paymentKey: 'pay_a' })).toThrow(/not allowed/);
    const charge = describeTossCall({
      operation: 'charge',
      billingKey: 'billing_test_key',
      customerKey: 'user1',
      amount: 4000,
      orderId: 'toss_user1_11111111-1111-4111-8111-111111111111',
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
      orderName: 'EXCLOAD PRO 구독',
      customerEmail: 'a@example.com',
      customerName: 'a',
    });
    expect(charge.path.startsWith('/v1/billing/')).toBe(true);
    expect(charge.method).toBe('POST');
  });

  it('does not cancel when the remaining balance cannot be confirmed', async () => {
    vi.stubEnv('TOSS_PROXY_HMAC_TEST', 'hmac-test');
    vi.stubEnv('TOSS_SECRET_KEY_TEST', 'test_sk_examplevalue000000000000');
    resetNonceCache();
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'DONE', paymentKey: 'pay_test', totalAmount: 4000 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const server = createTossProxyServer({ fetchImpl });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const body = JSON.stringify({
      operation: 'cancel',
      paymentKey: 'pay_test',
      idempotencyKey: 'refund_pay_test_0_1000',
      cancelReason: '고객 요청',
      cancelAmount: 1000,
    });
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
    const response = await fetch(`http://127.0.0.1:${port}${TOSS_INVOKE_PATH}`, {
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
    const payload = await response.json();
    expect(payload.code).toBe('CANCEL_BALANCE_UNKNOWN');
    expect(payload.httpStatus).toBe(409);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0][0])).toContain('/v1/payments/pay_test');
    expect(String(fetchImpl.mock.calls[0][0])).not.toContain('/cancel');
    await new Promise((resolve) => server.close(resolve));
  });

  it('accepts card and refund idempotency keys and rejects unsafe tokens', () => {
    const issue = describeTossCall({
      operation: 'issue',
      authKey: 'auth_test_key',
      customerKey: 'user_1',
      idempotencyKey: 'card:abc123',
    });
    expect(issue.path).toBe('/v1/billing/authorizations/issue');
    const cancel = describeTossCall({
      operation: 'cancel',
      paymentKey: 'pay_test_key',
      idempotencyKey: 'refund:request_1',
      cancelReason: '고객 요청',
    });
    expect(cancel.tossBody).toEqual({ cancelReason: '고객 요청' });
    expect(() =>
      describeTossCall({
        operation: 'issue',
        authKey: 'auth_test_key',
        customerKey: 'user_1',
        idempotencyKey: 'card/../../etc',
      })
    ).toThrow(/idempotency key/);
  });

  it('rejects amounts outside the plan prices', () => {
    expect(() =>
      describeTossCall({
        operation: 'charge',
        billingKey: 'billing_test_key',
        customerKey: 'user1',
        amount: 100,
        orderId: 'toss_user1_11111111-1111-4111-8111-111111111111',
        idempotencyKey: '11111111-1111-4111-8111-111111111111',
        orderName: 'EXCLOAD PRO 구독',
      })
    ).toThrow(/amount/);
  });

  it('rejects a reused nonce and does not call Toss again', async () => {
    vi.stubEnv('TOSS_PROXY_HMAC_TEST', 'hmac-test');
    vi.stubEnv('TOSS_SECRET_KEY_TEST', 'test_sk_examplevalue000000000000');
    resetNonceCache();
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'DONE', paymentKey: 'pay_test', orderId: 'order_1', totalAmount: 4000 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const server = createTossProxyServer({ fetchImpl });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const body = JSON.stringify({
      operation: 'lookup',
      orderId: 'toss_user_11111111-1111-4111-8111-111111111111',
    });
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
    expect(first.status).toBe(200);
    expect(second.status).toBe(401);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const calledUrl = String(fetchImpl.mock.calls[0][0]);
    expect(calledUrl.startsWith('https://api.tosspayments.com/v1/payments/orders/')).toBe(true);
    await new Promise((resolve) => server.close(resolve));
  });

  it('rejects a nonce again after the in-memory cache is cleared', async () => {
    const nonceFile = 'D:/원클개발/원클프로젝트개발폴더/0310-0000-payment-toss/services/toss-proxy/.nonce-test.json';
    vi.stubEnv('TOSS_PROXY_NONCE_FILE', nonceFile);
    vi.stubEnv('TOSS_PROXY_HMAC_TEST', 'hmac-test');
    vi.stubEnv('TOSS_SECRET_KEY_TEST', 'test_sk_examplevalue000000000000');
    resetNonceCache();
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'DONE', paymentKey: 'pay_test' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const server = createTossProxyServer({ fetchImpl });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const body = JSON.stringify({
      operation: 'lookup',
      orderId: 'toss_user_11111111-1111-4111-8111-111111111111',
    });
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
    expect((await send()).status).toBe(200);
    forgetNonceMemory();
    expect((await send()).status).toBe(401);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const called = fetchImpl.mock.calls[0][1];
    expect(called.signal).toBeTruthy();
    await new Promise((resolve) => server.close(resolve));
  });

  it('rejects a test signature on the live key id before any Toss call', async () => {
    vi.stubEnv('TOSS_PROXY_ALLOW_LIVE', 'true');
    vi.stubEnv('TOSS_PROXY_HMAC_LIVE', 'hmac-live');
    vi.stubEnv('TOSS_PROXY_HMAC_TEST', 'hmac-test');
    vi.stubEnv('TOSS_SECRET_KEY', 'live_sk_examplevalue000000000000');
    vi.stubEnv('TOSS_SECRET_KEY_TEST', 'test_sk_examplevalue000000000000');
    resetNonceCache();
    const fetchImpl = vi.fn();
    const server = createTossProxyServer({ fetchImpl });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const body = JSON.stringify({
      operation: 'charge',
      billingKey: 'billing_test_key',
      customerKey: 'user1',
      amount: 40000,
      orderId: 'toss_user1_11111111-1111-4111-8111-111111111111',
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
      orderName: 'EXCLOAD YEARLY 구독',
    });
    const timestamp = new Date().toISOString();
    const nonce = randomUUID();
    const signature = signRequest({
      secret: 'hmac-test',
      timestamp,
      nonce,
      method: 'POST',
      path: TOSS_INVOKE_PATH,
      body,
    });
    const response = await fetch(`http://127.0.0.1:${port}${TOSS_INVOKE_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-excload-proxy-key-id': 'live',
        'x-excload-proxy-timestamp': timestamp,
        'x-excload-proxy-nonce': nonce,
        'x-excload-proxy-signature': signature,
      },
      body,
    });
    expect(response.status).toBe(401);
    expect(fetchImpl).not.toHaveBeenCalled();
    await new Promise((resolve) => server.close(resolve));
  });

  it('rejects an oversized Toss response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('x'.repeat(65537), { status: 200 }));
    const result = await callToss(
      {
        operation: 'lookup',
        method: 'GET',
        path: '/v1/payments/orders/toss_user_1',
        idempotencyKey: '',
        orderId: 'toss_user_1',
        tossBody: null,
      },
      'test_sk_examplevalue000000000000',
      fetchImpl
    );
    expect(result.code).toBe('UPSTREAM_TOO_LARGE');
    expect(result.paymentKey).toBe('');
  });

  it('does not enable live mode unless explicitly allowed', () => {
    vi.stubEnv('TOSS_PROXY_HMAC_LIVE', 'hmac-live');
    vi.stubEnv('TOSS_SECRET_KEY', 'live_sk_examplevalue000000000000');
    vi.stubEnv('TOSS_PROXY_ALLOW_LIVE', 'false');
    expect(selectKeyMaterial('live').error).toBe('live mode is disabled');
  });

  it('strips secrets from text', () => {
    expect(sanitizeText('실패 live_sk_abcdefghijklmnopqrstuv 이메일 a@b.com')).not.toContain('live_sk_');
    expect(sanitizeText('실패 live_sk_abcdefghijklmnopqrstuv')).not.toMatch(/live_sk_[A-Za-z0-9]+/);
  });
});
