import { describe, expect, it } from 'vitest';
import { cardSuccessIntent, cardSuccessPresentation } from '@/app/lib/toss/card-success-copy';

describe('card success copy', () => {
  it('asks a new subscriber to continue to payment', () => {
    const view = cardSuccessPresentation('register', 'yearly');
    expect(cardSuccessIntent(null)).toBe('register');
    expect(view.message).toContain('카드 등록이 완료되었습니다.');
    expect(view.actionLabel).toBe('결제 진행하기');
    expect(view.href).toBe('/subscribe?plan=yearly');
    expect(view.showPaymentAction).toBe(true);
  });

  it('sends a card change back to mypage without a payment button', () => {
    const view = cardSuccessPresentation('change', 'monthly');
    expect(cardSuccessIntent('change')).toBe('change');
    expect(view.title).toBe('결제카드 변경');
    expect(view.message).toContain('결제카드가 정상적으로 변경되었습니다.');
    expect(view.message).toContain('별도 결제는 발생하지 않았습니다.');
    expect(view.message).toContain('구독 기간과 결제 일정은 그대로입니다.');
    expect(view.actionLabel).toBe('마이페이지로 돌아가기');
    expect(view.href).toBe('/mypage');
    expect(view.showPaymentAction).toBe(false);
    expect(view.actionLabel).not.toContain('결제 진행하기');
  });
});
