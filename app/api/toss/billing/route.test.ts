import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { getServerSession, prisma, invokeTossProxy } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  invokeTossProxy: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    paymentAttempt: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    refundRequest: { findFirst: vi.fn() },
  },
}));

vi.mock('next-auth', () => ({ getServerSession }));
vi.mock('@/app/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/app/lib/prisma', () => ({ prisma }));
vi.mock('@/app/lib/toss/proxy-client', () => ({ invokeTossProxy }));
vi.mock('@/app/lib/toss/alerts', () => ({ notifyPaymentAlert: vi.fn() }));

import { POST } from '@/app/api/toss/billing/route';
import { openBillingKey } from '@/app/lib/toss/billing-key-secret';

const RECOVERY_KEY = Buffer.alloc(32, 7).toString('base64');

function request(body: unknown) {
  return new NextRequest('http://localhost/api/toss/billing', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('billing key issue route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getServerSession.mockResolvedValue({ user: { id: 'user-1', email: 'member@example.com' } });
    prisma.user.findUnique.mockResolvedValue({ plan: 'FREE' });
    prisma.refundRequest.findFirst.mockResolvedValue(null);
    prisma.paymentAttempt.findFirst.mockResolvedValue(null);
    prisma.paymentAttempt.create.mockImplementation(async ({ data }) => ({
      id: 'card-1',
      idempotencyKey: 'idem-1',
      ...data,
    }));
    prisma.paymentAttempt.update.mockResolvedValue({});
    prisma.user.update.mockResolvedValue({});
    process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY = RECOVERY_KEY;
  });

  it('rejects a customerKey that is not the logged-in user and does not call Toss', async () => {
    const response = await POST(request({ authKey: 'auth_1234567890123456', customerKey: 'other-user' }));
    expect(response.status).toBe(403);
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });

  it('rejects a reused failed auth key', async () => {
    prisma.paymentAttempt.findFirst.mockResolvedValue({
      id: 'card-1',
      status: 'FAILED',
      billingKeyForRecovery: null,
      idempotencyKey: 'idem-1',
    });
    const response = await POST(request({ authKey: 'auth_1234567890123456', customerKey: 'user-1' }));
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe('AUTH_KEY_ALREADY_USED');
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });

  it('issues a billing key without charging and keeps the previous card when saving fails', async () => {
    invokeTossProxy.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      code: '',
      message: '',
      uncertain: false,
      status: '',
      paymentKey: '',
      billingKey: 'billing_new_key_12345678',
      orderId: '',
      totalAmount: null,
      cardCompany: '신한',
      maskedCardNumber: '1234',
    });
    prisma.user.update.mockRejectedValueOnce(new Error('db down'));
    const response = await POST(request({ authKey: 'auth_1234567890123456', customerKey: 'user-1' }));
    expect(response.status).toBe(500);
    expect(invokeTossProxy).toHaveBeenCalledTimes(1);
    expect(invokeTossProxy.mock.calls[0][0]).toBe('issue');
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    const recoveryUpdate = prisma.paymentAttempt.update.mock.calls.find(
      (call) => call[0]?.data?.billingKeyForRecovery
    );
    const stored = recoveryUpdate?.[0].data.billingKeyForRecovery as string;
    expect(stored).not.toContain('billing_new_key_12345678');
    expect(openBillingKey(stored)).toBe('billing_new_key_12345678');
  });

  it('does not store a plaintext billing key when the encryption key is missing', async () => {
    delete process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY;
    invokeTossProxy.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      code: '',
      message: '',
      uncertain: false,
      status: '',
      paymentKey: '',
      billingKey: 'billing_new_key_12345678',
      orderId: '',
      totalAmount: null,
      cardCompany: '신한',
      maskedCardNumber: '1234',
    });
    const response = await POST(request({ authKey: 'auth_1234567890123456', customerKey: 'user-1' }));
    expect(response.status).toBe(500);
    expect(prisma.user.update).not.toHaveBeenCalled();
    const stored = JSON.stringify(prisma.paymentAttempt.update.mock.calls);
    expect(stored).not.toContain('billing_new_key_12345678');
  });

  it('stores a yearly card registration as YEARLY', async () => {
    invokeTossProxy.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      code: '',
      message: '',
      uncertain: false,
      status: '',
      paymentKey: '',
      billingKey: 'billing_year_key',
      orderId: '',
      totalAmount: null,
    });
    const response = await POST(
      request({ authKey: 'auth_year_1234567890', customerKey: 'user-1', plan: 'yearly' })
    );
    expect(response.status).toBe(200);
    expect(prisma.paymentAttempt.create.mock.calls[0][0].data.plan).toBe('YEARLY');
    const saved = prisma.user.update.mock.calls[0][0].data.tossBillingKey as string;
    expect(saved.startsWith('v1.')).toBe(true);
    expect(saved).not.toContain('billing_year_key');
    expect(openBillingKey(saved)).toBe('billing_year_key');
    expect(invokeTossProxy.mock.calls[0][0]).toBe('issue');
  });

  it('does not issue again when the same auth key is already in progress', async () => {
    prisma.paymentAttempt.findFirst.mockResolvedValue({
      id: 'card-1',
      status: 'PENDING',
      billingKeyForRecovery: null,
      idempotencyKey: 'card:abc',
      createdAt: new Date(),
    });
    const response = await POST(request({ authKey: 'auth_1234567890123456', customerKey: 'user-1' }));
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe('CARD_REGISTER_IN_PROGRESS');
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });

  it('clears an expired recovery ciphertext and keeps the attempt row', async () => {
    prisma.paymentAttempt.findFirst.mockResolvedValue({
      id: 'card-old',
      status: 'NEEDS_REVIEW',
      billingKeyForRecovery: 'v1.expired.cipher.text',
      createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
      idempotencyKey: 'card:old',
    });
    const response = await POST(request({ authKey: 'auth_1234567890123456', customerKey: 'user-1' }));
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.code).toBe('BILLING_KEY_RECOVERY_EXPIRED');
    expect(prisma.paymentAttempt.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'card-old' },
        data: expect.objectContaining({
          billingKeyForRecovery: null,
          errorCode: 'BILLING_KEY_RECOVERY_EXPIRED',
          status: 'NEEDS_REVIEW',
        }),
      })
    );
    expect(invokeTossProxy).not.toHaveBeenCalled();
  });
});
