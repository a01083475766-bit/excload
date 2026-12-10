export type CardSuccessIntent = 'register' | 'change';

export function cardSuccessIntent(value: string | null | undefined): CardSuccessIntent {
  return value === 'change' ? 'change' : 'register';
}

export function cardSuccessPresentation(intent: CardSuccessIntent, plan: 'monthly' | 'yearly') {
  if (intent === 'change') {
    return {
      title: '결제카드 변경',
      message:
        '결제카드가 정상적으로 변경되었습니다.\n별도 결제는 발생하지 않았습니다. 이용 중인 구독 기간과 결제 일정은 그대로입니다.',
      href: '/mypage',
      actionLabel: '마이페이지로 돌아가기',
      showPaymentAction: false,
    };
  }
  return {
    title: '토스 카드 등록',
    message: '카드 등록이 완료되었습니다.\n이제 결제를 진행해주세요.',
    href: `/subscribe?plan=${plan}`,
    actionLabel: '결제 진행하기',
    showPaymentAction: true,
  };
}
