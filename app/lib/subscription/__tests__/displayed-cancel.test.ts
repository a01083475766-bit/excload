import { describe, expect, it } from 'vitest';
import { displayedSubscriptionCancel } from '../displayed-cancel';

describe('displayedSubscriptionCancel', () => {
  it('토스 결제 회원은 사용자 해지 예약을 과거 Stripe 구독보다 우선한다', () => {
    expect(displayedSubscriptionCancel({
      tossManaged: true,
      userCancelAtPeriodEnd: true,
      stripeCancelAtPeriodEnd: false,
    })).toBe(true);
  });

  it('Stripe 결제 회원은 Stripe 구독의 해지 예약을 따른다', () => {
    expect(displayedSubscriptionCancel({
      tossManaged: false,
      userCancelAtPeriodEnd: false,
      stripeCancelAtPeriodEnd: true,
    })).toBe(true);
  });
});
