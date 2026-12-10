import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getServerSession, prisma, invokeTossProxy } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  invokeTossProxy: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    subscription: { updateMany: vi.fn() },
    paymentAttempt: { create: vi.fn() },
    refundRequest: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('next-auth', () => ({ getServerSession }));
vi.mock('@/app/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/app/lib/prisma', () => ({ prisma }));
vi.mock('@/app/lib/toss/billing-key-secret', () => ({
  readStoredBillingKey: () => ({ ok: true, billingKey: 'billing_plain', legacy: false }),
}));
vi.mock('@/app/lib/toss/proxy-client', () => ({ invokeTossProxy }));

import { DELETE, GET } from '@/app/api/toss/card/route';

describe('toss card route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getServerSession.mockResolvedValue({ user: { id: 'user-1' } });
    invokeTossProxy.mockResolvedValue({ ok: true, httpStatus: 200, code: '', uncertain: false });
    prisma.paymentAttempt.create.mockResolvedValue({});
    prisma.refundRequest.findFirst.mockResolvedValue(null);
    prisma.$transaction.mockImplementation(async (ops: Promise<unknown>[]) => Promise.all(ops));
  });

  it('reports that a card exists without returning the stored billing key', async () => {
    prisma.user.findUnique.mockResolvedValue({
      tossBillingKey: 'v1.iv.tag.ciphertext',
      tossCardCompany: '신한',
      tossCardNumberMask: '1234',
    });
    const response = await GET();
    const body = await response.json();
    expect(body.hasBillingKey).toBe(true);
    expect(JSON.stringify(body)).not.toContain('v1.iv.tag.ciphertext');
  });

  it('clears the stored key on delete and does not create a payment', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      plan: 'FREE',
      tossBillingKey: 'v1.iv.tag.ciphertext',
    });
    const response = await DELETE();
    expect(response.status).toBe(200);
    expect(invokeTossProxy).toHaveBeenCalledWith('delete_billing_key', { billingKey: 'billing_plain' });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tossBillingKey: null }),
      })
    );
  });

  it('keeps the stored key when the billing-key delete fails', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      plan: 'FREE',
      tossBillingKey: 'v1.iv.tag.ciphertext',
    });
    invokeTossProxy.mockResolvedValue({
      ok: false,
      httpStatus: 500,
      code: 'BILLING_KEY_DELETE_FAILED',
      uncertain: true,
    });
    const response = await DELETE();
    expect(response.status).toBe(502);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.paymentAttempt.create).toHaveBeenCalled();
  });
});
