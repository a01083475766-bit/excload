/** 토스 결제 회원의 해지 예약은 사용자 행을 따른다. 과거 Stripe 구독 행이 덮어쓰지 않는다. */
export function displayedSubscriptionCancel(input: {
  tossManaged: boolean;
  userCancelAtPeriodEnd: boolean;
  stripeCancelAtPeriodEnd?: boolean | null;
}): boolean {
  if (input.tossManaged) return input.userCancelAtPeriodEnd;
  return input.stripeCancelAtPeriodEnd ?? input.userCancelAtPeriodEnd;
}
