import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBillingCycleKey, cardWidgetEventStatus } from '@/app/lib/toss/attempts';
import { classifyTossFailure } from '@/app/lib/toss/failure-class';
import { CARD_REGISTER_SYSTEM_MESSAGE, PAYMENT_UNKNOWN_MESSAGE, customerMessageForCharge } from '@/app/lib/toss/messages';
import { isRenewalEligible, sanitizePaymentText } from '@/app/lib/toss/payment-guards';
import { getTossProxyConfig, invokeTossProxy, resolveTossKeyMode } from '@/app/lib/toss/proxy-client';

describe('payment guards', () => {
  it('excludes members without a next billing date or a completed payment', () => {
    const now = new Date('2026-12-08T00:00:00.000Z');
    expect(
      isRenewalEligible({
        plan: 'YEARLY',
        hasBillingKey: true,
        cancelAtPeriodEnd: false,
        subscriptionStatus: 'active',
        nextBillingDate: null,
        hasCompletedTossPayment: true,
        now,
      })
    ).toBe(false);
    expect(
      isRenewalEligible({
        plan: 'YEARLY',
        hasBillingKey: true,
        cancelAtPeriodEnd: false,
        subscriptionStatus: 'active',
        nextBillingDate: new Date('2026-12-01T00:00:00.000Z'),
        hasCompletedTossPayment: false,
        now,
      })
    ).toBe(false);
    expect(
      isRenewalEligible({
        plan: 'YEARLY',
        hasBillingKey: true,
        cancelAtPeriodEnd: false,
        subscriptionStatus: 'active',
        nextBillingDate: new Date('2027-12-01T00:00:00.000Z'),
        hasCompletedTossPayment: true,
        now,
      })
    ).toBe(false);
    expect(
      isRenewalEligible({
        plan: 'PRO',
        hasBillingKey: true,
        cancelAtPeriodEnd: false,
        subscriptionStatus: 'active',
        nextBillingDate: new Date('2026-12-01T00:00:00.000Z'),
        hasCompletedTossPayment: true,
        now,
      })
    ).toBe(true);
  });

  it('keeps card widget events off the success status', () => {
    expect(cardWidgetEventStatus('USER_CANCEL')).toBe('CANCELED');
    expect(cardWidgetEventStatus('SUCCEEDED')).toBe('FAILED');
    expect(buildBillingCycleKey({
      userId: 'user1',
      purpose: 'renew',
      plan: 'YEARLY',
      nextBillingDate: new Date('2026-12-01T00:00:00.000Z'),
    })).toBe('renew:user1:2026-12-01T00:00:00.000Z');
    expect(buildBillingCycleKey({
      userId: 'user1',
      purpose: 'initial',
      plan: 'PRO',
      nextBillingDate: null,
    })).toBe('initial:user1:PRO');
  });

  it('classifies IP blocks as system failures and card declines as customer failures', () => {
    expect(classifyTossFailure('API_KEY_ACCESS_DENIED')).toBe('system');
    expect(classifyTossFailure('UNAUTHORIZED_KEY')).toBe('system');
    expect(classifyTossFailure('REJECT_CARD_COMPANY')).toBe('customer');
    expect(classifyTossFailure('PROXY_UNAVAILABLE')).toBe('system');
  });

  it('uses the approved customer sentences', () => {
    expect(CARD_REGISTER_SYSTEM_MESSAGE).toContain('카드 등록을 완료하지 못했습니다');
    expect(customerMessageForCharge({ uncertain: true })).toBe(PAYMENT_UNKNOWN_MESSAGE);
    expect(customerMessageForCharge({ uncertain: false, failureClass: 'system' })).toContain('일시적인 문제');
    expect(customerMessageForCharge({ uncertain: false, failureClass: 'customer' })).toContain('카드 정보를 확인');
  });

  it('removes secrets from stored messages', () => {
    expect(sanitizePaymentText('live_sk_abcdefghijklmnopqrstuv blocked')).toBe('[secret] blocked');
  });
});

describe('toss proxy client', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('never selects live mode outside production', () => {
    expect(resolveTossKeyMode({ VERCEL_ENV: 'preview' })).toBe('test');
    expect(resolveTossKeyMode({ VERCEL_ENV: 'production' })).toBe('disabled');
    expect(resolveTossKeyMode({ VERCEL_ENV: 'production', TOSS_PAYMENTS_MODE: 'live' })).toBe('live');
    expect(resolveTossKeyMode({ VERCEL_ENV: 'preview', TOSS_PAYMENTS_MODE: 'live' })).toBe('disabled');
    expect(
      getTossProxyConfig({
        VERCEL_ENV: 'preview',
        TOSS_PROXY_BASE_URL: 'https://pay-proxy.test',
        TOSS_PROXY_HMAC_LIVE: 'live-secret',
      }).ok
    ).toBe(false);
    expect(
      getTossProxyConfig({
        VERCEL_ENV: 'production',
        TOSS_PROXY_BASE_URL: 'https://pay-proxy.test',
        TOSS_PROXY_HMAC_LIVE: 'live-secret',
      }).ok
    ).toBe(false);
  });

  it('calls the payment proxy and does not call Toss directly', async () => {
    const transport = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, httpStatus: 200, status: 'DONE', paymentKey: 'pay_1', totalAmount: 4000 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const result = await invokeTossProxy(
      'charge',
      { orderId: 'toss_user_11111111-1111-4111-8111-111111111111', amount: 4000 },
      {
        transport,
        env: {
          VERCEL_ENV: 'preview',
          TOSS_PROXY_BASE_URL: 'https://pay-proxy.test',
          TOSS_PROXY_HMAC_TEST: 'hmac-test',
        },
      }
    );
    expect(result.ok).toBe(true);
    const url = String(transport.mock.calls[0][0]);
    expect(url.startsWith('https://pay-proxy.test/internal/toss/invoke')).toBe(true);
    expect(url).not.toContain('tosspayments.com');
    const headers = transport.mock.calls[0][1].headers as Record<string, string>;
    expect(headers['x-excload-proxy-key-id']).toBe('test');
    expect(headers.Authorization).toBeUndefined();
  });

  it('reports proxy outage as uncertain and does not throw', async () => {
    const result = await invokeTossProxy('lookup', { orderId: 'toss_user_1' }, {
      transport: vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')),
      env: {
        VERCEL_ENV: 'preview',
        TOSS_PROXY_BASE_URL: 'https://pay-proxy.test',
        TOSS_PROXY_HMAC_TEST: 'hmac-test',
      },
    });
    expect(result.ok).toBe(false);
    expect(result.uncertain).toBe(true);
    expect(result.code).toBe('PROXY_UNAVAILABLE');
  });
});
