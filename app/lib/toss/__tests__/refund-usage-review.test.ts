import { describe, expect, it } from 'vitest';
import { summarizeRefundUsage } from '../refund-usage-review';
import { canGrantInitialFreeBenefits } from '../../user-access-guard';

describe('summarizeRefundUsage', () => {
  it('결제 이후 차감만 사용으로 보고 환불 보류는 제외한다', () => {
    const paidAt = new Date('2026-12-10T10:00:00.000Z');
    const review = summarizeRefundUsage({
      paidAt,
      requestedAt: new Date('2026-12-10T12:00:00.000Z'),
      amount: 4000,
      refundedAmount: 0,
      history: [
        { change: 95000, reason: 'TOSS_PAYMENT_RESET', createdAt: paidAt },
        { change: -1000, reason: 'TEXT_CONVERT', createdAt: new Date('2026-12-10T11:00:00.000Z') },
        { change: -100000, reason: 'REFUND_REQUEST_HOLD', createdAt: new Date('2026-12-10T12:00:00.000Z') },
      ],
      orderSyncBatches: 0,
      shipmentUploads: 0,
      courierDownloads: 0,
    });
    expect(review.elapsedDays).toBe(0);
    expect(review.consumedPoints).toBe(1000);
    expect(review.textConvertCount).toBe(1);
    expect(review.downloadCount).toBe(0);
    expect(review.remainingAmount).toBe(4000);
  });
});

describe('canGrantInitialFreeBenefits', () => {
  it('유료 플랜이거나 환불 보류가 있으면 가입 보너스를 다시 주지 않는다', () => {
    expect(canGrantInitialFreeBenefits({
      signupBonusClaimed: false,
      points: 0,
      plan: 'PRO',
      hasPaidPayment: true,
      hasRefundHold: true,
    })).toBe(false);
    expect(canGrantInitialFreeBenefits({
      signupBonusClaimed: false,
      points: 0,
      plan: 'FREE',
      hasPaidPayment: false,
      hasRefundHold: false,
    })).toBe(true);
  });
});
