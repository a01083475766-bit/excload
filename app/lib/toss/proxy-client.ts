import { createHash, createHmac, randomUUID } from 'crypto';
import { sanitizePaymentText } from '@/app/lib/toss/payment-guards';

export const TOSS_PROXY_PATH = '/internal/toss/invoke';

export type TossKeyMode = 'live' | 'test';
export type TossOperation = 'issue' | 'charge' | 'lookup' | 'lookup_payment' | 'cancel' | 'delete_billing_key';

export type TossProxyResult = {
  ok: boolean;
  httpStatus: number;
  code: string;
  message: string;
  uncertain: boolean;
  status: string;
  paymentKey: string;
  billingKey: string;
  orderId: string;
  totalAmount: number | null;
  balanceAmount: number | null;
  transactionKey: string;
  cardCompany: string;
  maskedCardNumber: string;
};

function hashBody(body: string) {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

type TossProcessEnv = Partial<NodeJS.ProcessEnv>;

export function resolveTossKeyMode(env: TossProcessEnv = process.env): TossKeyMode | 'disabled' {
  if (env.VERCEL_ENV === 'production') {
    return env.TOSS_PAYMENTS_MODE === 'live' ? 'live' : 'disabled';
  }
  if (env.TOSS_PAYMENTS_MODE === 'live') return 'disabled';
  return 'test';
}

function proxySecret(mode: TossKeyMode, env: TossProcessEnv) {
  return mode === 'live' ? env.TOSS_PROXY_HMAC_LIVE?.trim() : env.TOSS_PROXY_HMAC_TEST?.trim();
}

export function getTossProxyConfig(env: TossProcessEnv = process.env) {
  const mode = resolveTossKeyMode(env);
  const baseUrl = env.TOSS_PROXY_BASE_URL?.trim().replace(/\/+$/, '') || '';
  if (mode === 'disabled') {
    return { ok: false as const, code: 'LIVE_PAYMENTS_DISABLED', mode };
  }
  const secret = proxySecret(mode, env) || '';
  if (mode === 'live' && env.VERCEL_ENV !== 'production') {
    return { ok: false as const, code: 'LIVE_PAYMENTS_DISABLED', mode };
  }
  if (mode === 'live' && env.TOSS_PAYMENTS_MODE !== 'live') {
    return { ok: false as const, code: 'LIVE_PAYMENTS_DISABLED', mode };
  }
  if (!baseUrl || !secret) {
    return { ok: false as const, code: 'PROXY_NOT_CONFIGURED', mode };
  }
  return { ok: true as const, mode, baseUrl, secret };
}

function uncertain(httpStatus: number, code: string) {
  if (httpStatus === 0 || httpStatus === 408 || httpStatus === 409 || httpStatus >= 500) return true;
  return code === 'IDEMPOTENT_REQUEST_PROCESSING';
}

export async function invokeTossProxy(
  operation: TossOperation,
  payload: Record<string, unknown>,
  options?: { transport?: typeof fetch; env?: TossProcessEnv }
): Promise<TossProxyResult> {
  const env = options?.env ?? process.env;
  const config = getTossProxyConfig(env);
  const empty = {
    status: '',
    paymentKey: '',
    billingKey: '',
    orderId: typeof payload.orderId === 'string' ? payload.orderId : '',
    totalAmount: null,
    balanceAmount: null,
    transactionKey: '',
    cardCompany: '',
    maskedCardNumber: '',
  };
  if (!config.ok) {
    return {
      ok: false,
      httpStatus: 503,
      code: config.code,
      message: '',
      uncertain: false,
      ...empty,
    };
  }

  const body = JSON.stringify({ operation, ...payload });
  const timestamp = new Date().toISOString();
  const nonce = randomUUID();
  const message = `${timestamp}\n${nonce}\nPOST\n${TOSS_PROXY_PATH}\n${hashBody(body)}`;
  const signature = createHmac('sha256', config.secret).update(message, 'utf8').digest('hex');
  const transport = options?.transport ?? fetch;

  let response: Response;
  try {
    response = await transport(`${config.baseUrl}${TOSS_PROXY_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-excload-proxy-timestamp': timestamp,
        'x-excload-proxy-nonce': nonce,
        'x-excload-proxy-signature': signature,
        'x-excload-proxy-request-id': randomUUID(),
        'x-excload-proxy-key-id': config.mode,
      },
      body,
    });
  } catch {
    return {
      ok: false,
      httpStatus: 0,
      code: 'PROXY_UNAVAILABLE',
      message: '',
      uncertain: true,
      ...empty,
    };
  }

  let parsed: Record<string, unknown> = {};
  try {
    parsed = (await response.json()) as Record<string, unknown>;
  } catch {
    parsed = {};
  }

  if (!response.ok || parsed.ok === false) {
    const code = typeof parsed.code === 'string' && parsed.code
      ? parsed.code
      : response.status === 401
        ? 'PROXY_AUTH_FAILED'
        : 'PROXY_UNAVAILABLE';
    return {
      ok: false,
      httpStatus: response.status,
      code,
      message: sanitizePaymentText(parsed.message || parsed.error),
      uncertain: uncertain(response.status, code) || parsed.uncertain === true,
      ...empty,
    };
  }

  const httpStatus = typeof parsed.httpStatus === 'number' ? parsed.httpStatus : response.status;
  const code = typeof parsed.code === 'string' ? parsed.code : '';
  const tossOk = httpStatus >= 200 && httpStatus < 300;
  return {
    ok: tossOk,
    httpStatus,
    code,
    message: sanitizePaymentText(parsed.message),
    uncertain: tossOk ? false : uncertain(httpStatus, code),
    status: typeof parsed.status === 'string' ? parsed.status : '',
    paymentKey: typeof parsed.paymentKey === 'string' ? parsed.paymentKey : '',
    billingKey: typeof parsed.billingKey === 'string' ? parsed.billingKey : '',
    orderId: typeof parsed.orderId === 'string' ? parsed.orderId : empty.orderId,
    totalAmount: typeof parsed.totalAmount === 'number' ? parsed.totalAmount : null,
    balanceAmount: typeof parsed.balanceAmount === 'number' ? parsed.balanceAmount : null,
    transactionKey: typeof parsed.transactionKey === 'string' ? parsed.transactionKey : '',
    cardCompany: typeof parsed.cardCompany === 'string' ? parsed.cardCompany : '',
    maskedCardNumber: sanitizePaymentText(parsed.maskedCardNumber),
  };
}
