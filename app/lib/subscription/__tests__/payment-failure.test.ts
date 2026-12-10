import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SUBSCRIPTION_GRACE_DAYS,
  applyGraceExpiryIfNeeded,
  isPastDueStatus,
  paymentFailureClearData,
  recordPaymentFailure,
} from '../payment-failure';

const { findUnique, update } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/app/lib/prisma', () => ({
  prisma: {
    user: {
      findUnique,
      update,
    },
  },
}));

describe('payment-failure', () => {
  it('isPastDueStatus', () => {
    expect(isPastDueStatus('past_due')).toBe(true);
    expect(isPastDueStatus('active')).toBe(false);
    expect(isPastDueStatus(null)).toBe(false);
  });

  it('paymentFailureClearData resets fields', () => {
    expect(paymentFailureClearData()).toEqual({
      subscriptionStatus: 'active',
      paymentFailedAt: null,
      paymentFailureReason: null,
      paymentRetryCount: 0,
      gracePeriodUntil: null,
      paymentFailureClass: null,
    });
  });

  it('grace period is 3 days', () => {
    expect(SUBSCRIPTION_GRACE_DAYS).toBe(3);
  });

  beforeEach(() => {
    findUnique.mockReset();
    update.mockReset();
  });

  it('does not cancel a paid plan for a system failure', async () => {
    findUnique.mockResolvedValue({
      id: 'user-1',
      subscriptionStatus: 'past_due',
      gracePeriodUntil: new Date(Date.now() - 1000),
      paymentFailureClass: 'system',
    });
    await expect(applyGraceExpiryIfNeeded('user-1')).resolves.toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('records a system failure without starting the grace period', async () => {
    findUnique.mockResolvedValue({
      subscriptionStatus: 'active',
      gracePeriodUntil: null,
      paymentRetryCount: 0,
    });
    update.mockResolvedValue({});
    await recordPaymentFailure('user-1', 'IP 차단', 'API_KEY_ACCESS_DENIED', 'system');
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paymentFailureClass: 'system',
        }),
      })
    );
    const data = update.mock.calls[0][0].data;
    expect(data.subscriptionStatus).toBeUndefined();
    expect(data.gracePeriodUntil).toBeUndefined();
  });
});
