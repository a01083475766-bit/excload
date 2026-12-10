import { describe, expect, it } from 'vitest';
import { freeUsageTarget, preservedPointsAfterUsage } from '@/app/lib/subscription/free-usage-policy';

describe('free usage after paid access ends', () => {
  it('replaces paid usage with the free grant and keeps admin points', () => {
    const preserved = preservedPointsAfterUsage([
      { change: 95000, reason: 'TOSS_PAYMENT_RESET', createdAt: new Date('2026-01-01T00:00:00Z') },
      { change: 20000, reason: 'AKMAN', createdAt: new Date('2026-01-02T00:00:00Z') },
      { change: -10000, reason: 'TEXT_CONVERT', createdAt: new Date('2026-01-03T00:00:00Z') },
      { change: -110000, reason: 'REFUND_REQUEST_HOLD', createdAt: new Date('2026-01-04T00:00:00Z') },
    ]);
    expect(preserved).toBe(20000);
    expect(freeUsageTarget(preserved)).toBe(25000);
  });

  it('does not treat a second free-usage adjustment as a new grant', () => {
    const preserved = preservedPointsAfterUsage([
      { change: 95000, reason: 'TOSS_PAYMENT_RESET', createdAt: new Date('2026-01-01T00:00:00Z') },
      { change: 3000, reason: '사용량 제공', createdAt: new Date('2026-01-02T00:00:00Z') },
      { change: -98000, reason: 'PAID_ACCESS_ENDED_FREE_USAGE', createdAt: new Date('2026-02-01T00:00:00Z') },
    ]);
    expect(preserved).toBe(3000);
    expect(freeUsageTarget(preserved)).toBe(8000);
  });
});
