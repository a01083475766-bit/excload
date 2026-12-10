export const CARD_REGISTER_SYSTEM_MESSAGE =
  '현재 결제 시스템에 일시적인 문제가 발생하여 카드 등록을 완료하지 못했습니다. 잠시 후 다시 시도하거나 고객센터로 문의해 주세요.';

export const PAYMENT_SYSTEM_MESSAGE =
  '현재 결제 시스템에 일시적인 문제가 발생하여 결제를 완료하지 못했습니다. 잠시 후 다시 시도하거나 고객센터로 문의해 주세요.';

export const PAYMENT_UNKNOWN_MESSAGE =
  '현재 결제 결과를 확인하고 있습니다. 중복결제 방지를 위해 다시 결제하지 말아 주세요.';

export const PAYMENT_CONFIRMED_FAIL_MESSAGE =
  '결제에 실패했습니다. 카드 정보를 확인한 뒤 다시 시도해 주세요.';

export const CARD_REGISTER_CANCELED_MESSAGE = '카드 등록이 취소되었습니다.';

export function customerMessageForCharge(input: {
  uncertain: boolean;
  failureClass?: 'customer' | 'system';
}): string {
  if (input.uncertain) return PAYMENT_UNKNOWN_MESSAGE;
  if (input.failureClass === 'system') return PAYMENT_SYSTEM_MESSAGE;
  return PAYMENT_CONFIRMED_FAIL_MESSAGE;
}
