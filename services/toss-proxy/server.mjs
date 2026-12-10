/**
 * 엑클로드 토스 결제 전용 프록시.
 * 주문연동 프록시(server.mjs, allowed-hosts)와 프로세스·비밀·경로를 공유하지 않는다.
 *
 * POST /internal/toss/invoke
 * GET  /healthz
 *
 * 시크릿 키는 이 프로세스 환경변수에만 둔다.
 * 호출자가 넘긴 URL·Authorization 은 받지 않는다.
 */
import { createHash, createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TOSS_INVOKE_PATH = '/internal/toss/invoke';
export const MAX_AGE_MS = 5 * 60 * 1000;
export const NONCE_TTL_MS = 10 * 60 * 1000;
export const ALLOWED_AMOUNTS = new Set([4000, 40000]);
const TOSS_ORIGIN = 'https://api.tosspayments.com';

const PORT = Number(process.env.PORT || 8788);

function readEnv() {
  return {
    hmacLive: process.env.TOSS_PROXY_HMAC_LIVE?.trim() || '',
    hmacTest: process.env.TOSS_PROXY_HMAC_TEST?.trim() || '',
    secretLive: process.env.TOSS_SECRET_KEY?.trim() || '',
    secretTest: process.env.TOSS_SECRET_KEY_TEST?.trim() || '',
    allowLive: process.env.TOSS_PROXY_ALLOW_LIVE === 'true',
  };
}

const nonceSeen = new Map();

export function resetNonceCache() {
  nonceSeen.clear();
  const file = process.env.TOSS_PROXY_NONCE_FILE;
  if (!file) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '{}');
  } catch {
    // 테스트에서 경로가 없으면 메모리만 비운다.
  }
}

export function forgetNonceMemory() {
  nonceSeen.clear();
}

function loadPersistedNonces(now) {
  const file = process.env.TOSS_PROXY_NONCE_FILE;
  if (!file) return;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return;
    for (const [key, seenAt] of Object.entries(raw)) {
      if (typeof seenAt === 'number' && now - seenAt < NONCE_TTL_MS) nonceSeen.set(key, seenAt);
    }
  } catch {
    // 파일이 없으면 새 저장소로 시작한다.
  }
}

function persistNonces(now) {
  const file = process.env.TOSS_PROXY_NONCE_FILE;
  if (!file) return;
  const cutoff = now - NONCE_TTL_MS;
  const data = {};
  for (const [key, seenAt] of nonceSeen) {
    if (seenAt >= cutoff) data[key] = seenAt;
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data));
}

function rememberNonce(nonce, now) {
  loadPersistedNonces(now);
  const cutoff = now - NONCE_TTL_MS;
  for (const [key, seenAt] of nonceSeen) {
    if (seenAt < cutoff) nonceSeen.delete(key);
  }
  if (nonceSeen.has(nonce)) return false;
  nonceSeen.set(nonce, now);
  if (nonceSeen.size > 5000) {
    const oldest = nonceSeen.keys().next().value;
    if (oldest) nonceSeen.delete(oldest);
  }
  try {
    persistNonces(now);
  } catch {
    nonceSeen.delete(nonce);
    return false;
  }
  return true;
}

export function hashBody(body) {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

export function buildSignatureMessage({ timestamp, nonce, method, path, body }) {
  return `${timestamp}\n${nonce}\n${method.toUpperCase()}\n${path}\n${hashBody(body)}`;
}

export function signRequest({ secret, timestamp, nonce, method, path, body }) {
  const message = buildSignatureMessage({ timestamp, nonce, method, path, body });
  return createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

function signaturesMatch(expected, actual) {
  if (typeof actual !== 'string' || expected.length !== actual.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(actual, 'utf8'));
  } catch {
    return false;
  }
}

export function sanitizeText(value) {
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

function header(req, name) {
  const value = req.headers[name];
  return typeof value === 'string' ? value : '';
}

function basicAuth(secretKey) {
  return `Basic ${Buffer.from(`${secretKey}:`, 'utf8').toString('base64')}`;
}

function lastCancelTransactionKey(parsed) {
  const cancels = Array.isArray(parsed.cancels) ? parsed.cancels : [];
  const last = cancels[cancels.length - 1];
  return last && typeof last.transactionKey === 'string' ? last.transactionKey.slice(0, 120) : '';
}

function isSafeToken(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max && /^[A-Za-z0-9._~:-]+$/.test(value);
}

export function selectKeyMaterial(keyId) {
  const env = readEnv();
  if (keyId === 'test') {
    if (!env.hmacTest || !env.secretTest) return { error: 'test key is not configured' };
    return { hmac: env.hmacTest, secret: env.secretTest, mode: 'test' };
  }
  if (keyId === 'live') {
    if (!env.allowLive) return { error: 'live mode is disabled' };
    if (!env.hmacLive || !env.secretLive) return { error: 'live key is not configured' };
    return { hmac: env.hmacLive, secret: env.secretLive, mode: 'live' };
  }
  return { error: 'unknown key id' };
}

/**
 * @param {unknown} payload
 */
export function describeTossCall(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('invalid payload');
  }
  const body = /** @type {Record<string, unknown>} */ (payload);
  if ('url' in body || 'authorization' in body || 'headers' in body || 'Authorization' in body) {
    throw new Error('caller url or authorization is not allowed');
  }
  const operation = body.operation;
  if (operation === 'issue') {
    if (!isSafeToken(body.authKey, 300) || !isSafeToken(body.customerKey, 200)) {
      throw new Error('invalid issue payload');
    }
    if (body.idempotencyKey != null && !isSafeToken(body.idempotencyKey, 300)) {
      throw new Error('invalid idempotency key');
    }
    return {
      operation: 'issue',
      method: 'POST',
      path: '/v1/billing/authorizations/issue',
      idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '',
      orderId: '',
      tossBody: { authKey: body.authKey, customerKey: body.customerKey },
    };
  }
  if (operation === 'charge') {
    if (!isSafeToken(body.billingKey, 300) || !isSafeToken(body.customerKey, 200)) {
      throw new Error('invalid charge payload');
    }
    if (!isSafeToken(body.orderId, 80) || !isSafeToken(body.idempotencyKey, 300)) {
      throw new Error('invalid charge identity');
    }
    if (!ALLOWED_AMOUNTS.has(body.amount)) throw new Error('amount is not allowed');
    const orderName = typeof body.orderName === 'string' ? body.orderName.slice(0, 100) : '';
    if (!orderName) throw new Error('orderName is required');
    const customerEmail = typeof body.customerEmail === 'string' ? body.customerEmail.slice(0, 200) : '';
    const customerName = typeof body.customerName === 'string' ? body.customerName.slice(0, 100) : '';
    return {
      operation: 'charge',
      method: 'POST',
      path: `/v1/billing/${encodeURIComponent(String(body.billingKey))}`,
      idempotencyKey: body.idempotencyKey,
      orderId: body.orderId,
      tossBody: {
        customerKey: body.customerKey,
        amount: body.amount,
        orderId: body.orderId,
        orderName,
        customerEmail,
        customerName,
        taxFreeAmount: 0,
      },
    };
  }
  if (operation === 'lookup') {
    if (!isSafeToken(body.orderId, 80)) throw new Error('invalid lookup payload');
    return {
      operation: 'lookup',
      method: 'GET',
      path: `/v1/payments/orders/${encodeURIComponent(String(body.orderId))}`,
      idempotencyKey: '',
      orderId: body.orderId,
      paymentKey: '',
      cancelAmount: null,
      tossBody: null,
    };
  }
  if (operation === 'lookup_payment') {
    if (!isSafeToken(body.paymentKey, 200)) throw new Error('invalid payment lookup payload');
    return {
      operation: 'lookup_payment',
      method: 'GET',
      path: `/v1/payments/${encodeURIComponent(String(body.paymentKey))}`,
      idempotencyKey: '',
      orderId: '',
      paymentKey: body.paymentKey,
      cancelAmount: null,
      tossBody: null,
    };
  }
  if (operation === 'cancel') {
    if (!isSafeToken(body.paymentKey, 200) || !isSafeToken(body.idempotencyKey, 300)) {
      throw new Error('invalid cancel payload');
    }
    const cancelReason = typeof body.cancelReason === 'string' ? body.cancelReason.trim().slice(0, 200) : '';
    if (!cancelReason) throw new Error('cancelReason is required');
    let cancelAmount = null;
    if (body.cancelAmount != null) {
      if (!Number.isInteger(body.cancelAmount) || body.cancelAmount < 1 || body.cancelAmount > 40000) {
        throw new Error('cancel amount is not allowed');
      }
      cancelAmount = body.cancelAmount;
    }
    return {
      operation: 'cancel',
      method: 'POST',
      path: `/v1/payments/${encodeURIComponent(String(body.paymentKey))}/cancel`,
      idempotencyKey: body.idempotencyKey,
      orderId: '',
      paymentKey: body.paymentKey,
      cancelAmount,
      tossBody: cancelAmount == null ? { cancelReason } : { cancelReason, cancelAmount },
    };
  }
  if (operation === 'delete_billing_key') {
    if (!isSafeToken(body.billingKey, 300)) throw new Error('invalid billing key delete payload');
    return {
      operation: 'delete_billing_key',
      method: 'DELETE',
      path: `/v1/billing/${encodeURIComponent(String(body.billingKey))}`,
      idempotencyKey: '',
      orderId: '',
      paymentKey: '',
      cancelAmount: null,
      tossBody: null,
    };
  }
  throw new Error('operation is not allowed');
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export function buildHealthPayload() {
  const env = readEnv();
  return {
    ok: true,
    service: 'toss-proxy',
    liveEnabled: env.allowLive && Boolean(env.hmacLive && env.secretLive),
    testConfigured: Boolean(env.hmacTest && env.secretTest),
  };
}

export async function callToss(described, secretKey, fetchImpl = fetch) {
  const headers = {
    Authorization: basicAuth(secretKey),
    'Content-Type': 'application/json',
  };
  if (described.method === 'POST' && described.idempotencyKey) {
    headers['Idempotency-Key'] = described.idempotencyKey;
  }
  const timeoutMs = Number(process.env.TOSS_PROXY_UPSTREAM_TIMEOUT_MS || 15000);
  const response = await fetchImpl(`${TOSS_ORIGIN}${described.path}`, {
    method: described.method,
    headers,
    body: described.tossBody ? JSON.stringify(described.tossBody) : undefined,
    signal: AbortSignal.timeout(Number.isFinite(timeoutMs) ? timeoutMs : 15000),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 65536) {
    return {
      httpStatus: 502,
      code: 'UPSTREAM_TOO_LARGE',
      message: '',
      status: '',
      paymentKey: '',
      billingKey: '',
      orderId: described.orderId,
      totalAmount: null,
      balanceAmount: null,
      transactionKey: '',
      cardCompany: '',
      maskedCardNumber: '',
    };
  }
  const text = bytes.toString('utf8');
  let parsed = {};
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = {};
    }
  }
  return {
    httpStatus: response.status,
    code: typeof parsed.code === 'string' ? parsed.code.slice(0, 80) : '',
    message: sanitizeText(typeof parsed.message === 'string' ? parsed.message : ''),
    status: typeof parsed.status === 'string' ? parsed.status : '',
    paymentKey: typeof parsed.paymentKey === 'string' ? parsed.paymentKey : '',
    billingKey: typeof parsed.billingKey === 'string' ? parsed.billingKey : '',
    orderId: typeof parsed.orderId === 'string' ? parsed.orderId : described.orderId,
    totalAmount: typeof parsed.totalAmount === 'number' ? parsed.totalAmount : null,
    balanceAmount: typeof parsed.balanceAmount === 'number' ? parsed.balanceAmount : null,
    transactionKey: lastCancelTransactionKey(parsed),
    cardCompany: typeof parsed.cardCompany === 'string' ? parsed.cardCompany.slice(0, 40) : '',
    maskedCardNumber: sanitizeText(
      typeof parsed.cardNumber === 'string'
        ? parsed.cardNumber
        : typeof parsed.card?.number === 'string'
          ? parsed.card.number
          : ''
    ).slice(0, 30),
  };
}

export function createTossProxyServer({ fetchImpl = fetch } = {}) {
  return createServer(async (req, res) => {
    if (req.url === '/healthz' && req.method === 'GET') {
      sendJson(res, 200, buildHealthPayload());
      return;
    }
    if (req.method !== 'POST' || req.url !== TOSS_INVOKE_PATH) {
      sendJson(res, 404, { ok: false, error: 'not found' });
      return;
    }

    const rawBody = await readBody(req);
    const keyId = header(req, 'x-excload-proxy-key-id');
    const timestamp = header(req, 'x-excload-proxy-timestamp');
    const nonce = header(req, 'x-excload-proxy-nonce');
    const signature = header(req, 'x-excload-proxy-signature');
    const requestId = header(req, 'x-excload-proxy-request-id') || randomUUID();
    const material = selectKeyMaterial(keyId);
    if (material.error) {
      sendJson(res, 401, { ok: false, error: 'proxy auth rejected' });
      return;
    }
    const requestTime = Date.parse(timestamp);
    const now = Date.now();
    if (!nonce || nonce.length < 16 || nonce.length > 80 || Number.isNaN(requestTime)) {
      sendJson(res, 401, { ok: false, error: 'proxy auth rejected' });
      return;
    }
    if (Math.abs(now - requestTime) > MAX_AGE_MS) {
      sendJson(res, 401, { ok: false, error: 'proxy auth rejected' });
      return;
    }
    const expected = signRequest({
      secret: material.hmac,
      timestamp,
      nonce,
      method: 'POST',
      path: TOSS_INVOKE_PATH,
      body: rawBody,
    });
    if (!signaturesMatch(expected, signature) || !rememberNonce(nonce, now)) {
      sendJson(res, 401, { ok: false, error: 'proxy auth rejected' });
      return;
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid json' });
      return;
    }

    let described;
    try {
      described = describeTossCall(payload);
    } catch (error) {
      sendJson(res, 400, {
        ok: false,
        error: sanitizeText(error instanceof Error ? error.message : 'invalid payload'),
      });
      return;
    }

    try {
      if (described.operation === 'cancel' && described.cancelAmount != null) {
        const looked = await callToss(
          {
            operation: 'lookup_payment',
            method: 'GET',
            path: `/v1/payments/${encodeURIComponent(described.paymentKey)}`,
            idempotencyKey: '',
            orderId: '',
            tossBody: null,
          },
          material.secret,
          fetchImpl
        );
        if (looked.balanceAmount == null) {
          sendJson(res, 200, {
            ok: true,
            operation: 'cancel',
            ...looked,
            httpStatus: looked.httpStatus >= 200 && looked.httpStatus < 300 ? 409 : looked.httpStatus,
            code: 'CANCEL_BALANCE_UNKNOWN',
            balanceAmount: null,
            uncertain: true,
          });
          return;
        }
        if (described.cancelAmount > looked.balanceAmount) {
          sendJson(res, 200, {
            ok: true,
            operation: 'cancel',
            httpStatus: 400,
            code: 'CANCEL_EXCEEDS_BALANCE',
            message: '',
            status: looked.status,
            paymentKey: described.paymentKey,
            billingKey: '',
            orderId: looked.orderId,
            totalAmount: looked.totalAmount,
            balanceAmount: looked.balanceAmount,
            transactionKey: '',
            cardCompany: '',
            maskedCardNumber: '',
          });
          return;
        }
      }
      const result = await callToss(described, material.secret, fetchImpl);
      console.info('[toss-proxy] invoke', {
        requestId,
        operation: described.operation,
        orderId: described.orderId || undefined,
        httpStatus: result.httpStatus,
        code: result.code || undefined,
      });
      sendJson(res, 200, { ok: true, operation: described.operation, ...result });
    } catch (error) {
      console.error('[toss-proxy] upstream failed', {
        requestId,
        operation: described.operation,
        orderId: described.orderId || undefined,
      });
      sendJson(res, 502, { ok: false, error: 'upstream failed', uncertain: true });
    }
  });
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isMainModule()) {
  if (!process.env.TOSS_PROXY_HMAC_TEST?.trim() && !process.env.TOSS_PROXY_HMAC_LIVE?.trim()) {
    console.error('TOSS_PROXY_HMAC_TEST or TOSS_PROXY_HMAC_LIVE is required');
    process.exit(1);
  }
  const server = createTossProxyServer();
  server.listen(PORT, '127.0.0.1', () => {
    console.info(`toss proxy listening on 127.0.0.1:${PORT}`);
  });
}
