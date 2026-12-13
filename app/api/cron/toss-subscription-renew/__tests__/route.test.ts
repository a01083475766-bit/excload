import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { authorizeCron } from '@/app/lib/cron/authorize-cron';
import { GET, POST } from '../route';
import { prisma } from '@/app/lib/prisma';
import { executeTossBillingCharge } from '@/app/lib/toss/execute-billing-charge';

type MockChain = {
  mockResolvedValue: (value: unknown) => MockChain;
  mockResolvedValueOnce: (value: unknown) => MockChain;
};

function asMock(fn: unknown) {
  return fn as MockChain;
}

vi.mock('@/app/lib/prisma', () => ({
  prisma: {
    user: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      update: vi.fn(),
      findFirst: vi.fn(),
    },
    subscription: { findFirst: vi.fn() },
    refundRequest: { findFirst: vi.fn().mockResolvedValue(null) },
    pointHistory: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn() },
  },
}));
vi.mock('@/app/lib/toss/execute-billing-charge', () => ({
  executeTossBillingCharge: vi.fn(),
}));

describe('toss-subscription-renew cron route', () => {
  const originalSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    process.env.CRON_SECRET = 'test-cron-secret';
  });

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = originalSecret;
    }
    vi.clearAllMocks();
  });

  it('authorizeCron accepts Bearer CRON_SECRET', () => {
    const req = new NextRequest('http://localhost/api/cron/toss-subscription-renew', {
      headers: { authorization: 'Bearer test-cron-secret' },
    });
    expect(authorizeCron(req)).toBe(true);
  });

  it('authorizeCron rejects missing or wrong secret', () => {
    expect(
      authorizeCron(new NextRequest('http://localhost/api/cron/toss-subscription-renew'))
    ).toBe(false);
    expect(
      authorizeCron(
        new NextRequest('http://localhost/api/cron/toss-subscription-renew', {
          headers: { authorization: 'Bearer wrong' },
        })
      )
    ).toBe(false);
  });

  it('GET returns 401 without authorization', async () => {
    const res = await GET(new NextRequest('http://localhost/api/cron/toss-subscription-renew'));
    expect(res.status).toBe(401);
  });

  it('POST returns 401 without authorization', async () => {
    const res = await POST(new NextRequest('http://localhost/api/cron/toss-subscription-renew'));
    expect(res.status).toBe(401);
  });

  it('GET returns 200 with valid Bearer (empty candidate list)', async () => {
    const res = await GET(
      new NextRequest('http://localhost/api/cron/toss-subscription-renew', {
        headers: { authorization: 'Bearer test-cron-secret' },
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.processed).toBe(0);
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          plan: { in: ['PRO', 'YEARLY'] },
          tossBillingKey: { not: null },
          cancelAtPeriodEnd: false,
          subscriptionStatus: { not: 'canceled' },
        }),
      })
    );
  });

  it('does not skip a Toss renewal only because old Stripe rows have no period end', async () => {
    asMock(prisma.user.findMany)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'user-1', plan: 'PRO' }]);
    asMock(prisma.subscription.findFirst).mockResolvedValue({
      status: 'active',
      stripeSubscriptionId: 'sub_old',
      currentPeriodEnd: null,
      paymentProvider: null,
    });
    const res = await GET(
      new NextRequest('http://localhost/api/cron/toss-subscription-renew', {
        headers: { authorization: 'Bearer test-cron-secret' },
      })
    );
    const body = await res.json();
    expect(body.results).toEqual([
      expect.objectContaining({ userId: 'user-1', error: 'RENEWAL_SKIP_LOCKED_OR_NOT_DUE' }),
    ]);
    expect(executeTossBillingCharge).not.toHaveBeenCalled();
  });

  it('skips a Toss renewal while a Stripe period is still open', async () => {
    asMock(prisma.user.findMany)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'user-1', plan: 'PRO' }]);
    asMock(prisma.subscription.findFirst).mockResolvedValue({
      status: 'active',
      stripeSubscriptionId: 'sub_live',
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
      paymentProvider: 'STRIPE',
    });
    const res = await GET(
      new NextRequest('http://localhost/api/cron/toss-subscription-renew', {
        headers: { authorization: 'Bearer test-cron-secret' },
      })
    );
    const body = await res.json();
    expect(body.results).toEqual([
      expect.objectContaining({ userId: 'user-1', error: 'STRIPE_ACTIVE_SKIP' }),
    ]);
    expect(executeTossBillingCharge).not.toHaveBeenCalled();
  });
});
