import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addMonthsKeepingOriginalDay,
  nextFutureMonthlyDate,
  tryResetYearlyMonthlyUsage,
  YEARLY_MONTHLY_USAGE_RESET_REASON,
  type YearlyUsageResetUser,
} from '@/app/lib/subscription/paid-usage-reset';

const { prisma } = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), updateMany: vi.fn() },
    pointHistory: { create: vi.fn() },
    payment: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('@/app/lib/prisma', () => ({ prisma }));

function user(overrides: Partial<YearlyUsageResetUser> = {}): YearlyUsageResetUser {
  return {
    id: 'year-user',
    email: 'year@example.com',
    plan: 'YEARLY',
    points: 1200,
    nextPointDate: new Date('2026-11-10T02:00:00.000Z'),
    nextBillingDate: new Date('2027-12-10T02:00:00.000Z'),
    subscriptionStatus: 'active',
    cancelAtPeriodEnd: false,
    ...overrides,
  };
}

describe('yearly monthly usage reset dates', () => {
  it('keeps the 31st and lands on the leap-day February', () => {
    const next = addMonthsKeepingOriginalDay(new Date(2024, 0, 31, 9, 30, 0), 1);
    expect(next.getFullYear()).toBe(2024);
    expect(next.getMonth()).toBe(1);
    expect(next.getDate()).toBe(29);
  });

  it('moves a leap day forward to February 28 of a non-leap year', () => {
    const next = addMonthsKeepingOriginalDay(new Date(2024, 1, 29, 9, 0, 0), 12);
    expect(next.getFullYear()).toBe(2025);
    expect(next.getMonth()).toBe(1);
    expect(next.getDate()).toBe(28);
  });

  it('returns one future date after several missed months', () => {
    const anchor = new Date(2024, 0, 31, 9, 0, 0);
    const now = new Date(2024, 4, 15, 9, 0, 0);
    const next = nextFutureMonthlyDate(anchor, now);
    expect(next.getFullYear()).toBe(2024);
    expect(next.getMonth()).toBe(4);
    expect(next.getDate()).toBe(31);
  });
});

describe('tryResetYearlyMonthlyUsage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    prisma.user.findUnique.mockResolvedValue({
      id: 'year-user',
      email: 'year@example.com',
      plan: 'YEARLY',
      points: 100000,
      nextPointDate: new Date('2026-12-10T02:00:00.000Z'),
    });
  });

  it('resets the balance to 100000 without creating a payment', async () => {
    const now = new Date('2026-12-10T03:00:00.000Z');
    const result = await tryResetYearlyMonthlyUsage(user(), now);
    expect(result.status).toBe('granted');
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ points: 100000 }),
      })
    );
    expect(prisma.pointHistory.create).toHaveBeenCalledWith({
      data: {
        userId: 'year-user',
        change: 98800,
        reason: YEARLY_MONTHLY_USAGE_RESET_REASON,
      },
    });
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  it('does not grant again when the conditional update loses the race', async () => {
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    const result = await tryResetYearlyMonthlyUsage(
      user(),
      new Date('2026-12-10T03:00:00.000Z')
    );
    expect(result.status).toBe('already_granted');
    expect(prisma.pointHistory.create).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  it('does not grant a second time in the same month', async () => {
    const result = await tryResetYearlyMonthlyUsage(
      user({ nextPointDate: new Date('2026-12-20T00:00:00.000Z') }),
      new Date('2026-12-10T03:00:00.000Z')
    );
    expect(result.status).toBe('not_due');
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it('keeps granting a cancel-at-period-end member until the paid period ends', async () => {
    const result = await tryResetYearlyMonthlyUsage(
      user({ cancelAtPeriodEnd: true, subscriptionStatus: 'active' }),
      new Date('2026-12-10T03:00:00.000Z')
    );
    expect(result.status).toBe('granted');
  });

  it('stops after the paid period ends and does not call a payment API', async () => {
    const result = await tryResetYearlyMonthlyUsage(
      user({ nextBillingDate: new Date('2026-12-01T00:00:00.000Z') }),
      new Date('2026-12-10T03:00:00.000Z')
    );
    expect(result.status).toBe('not_eligible');
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  it('does not reset a monthly PRO member', async () => {
    const result = await tryResetYearlyMonthlyUsage(
      user({ plan: 'PRO' }),
      new Date('2026-12-10T03:00:00.000Z')
    );
    expect(result.status).toBe('not_eligible');
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });
});
