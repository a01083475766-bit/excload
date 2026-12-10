import { describe, expect, it } from 'vitest';
import {
  buildRefundConfirmation,
  describeRefundFailure,
  parseWonInput,
  validatePartialAmount,
} from '../refund-admin-view';

describe('refund admin view', () => {
  it('parses comma won and rejects empty, decimal, and zero amounts', () => {
    expect(parseWonInput('4,000')).toEqual({ ok: true, amount: 4000 });
    expect(parseWonInput('')).toMatchObject({ ok: false });
    expect(parseWonInput('0')).toMatchObject({ ok: false });
    expect(parseWonInput('4000.5')).toMatchObject({ ok: false });
    expect(parseWonInput('-1000')).toMatchObject({ ok: false });
  });

  it('keeps a full refund distinct from a partial refund of the remaining balance', () => {
    expect(validatePartialAmount(4000, 4000)).toEqual({
      ok: false,
      error: '남은 금액 전부는 전액 환불로 처리해 주세요.',
    });
    expect(validatePartialAmount(5000, 4000).ok).toBe(false);
    expect(validatePartialAmount(1000, 4000)).toEqual({ ok: true });
  });

  it('explains the monthly failure as an input error before any Toss cancel', () => {
    const failure = describeRefundFailure({
      status: 'FAILED',
      settlement: 'continue_stop',
      attempt: null,
    });
    expect(failure?.category).toBe('사용자 입력 오류');
    expect(failure?.tossCalled).toBe(false);
    expect(failure?.detail).toContain('토스 취소 API는 호출되지 않았습니다');
  });

  it('puts the amount on the execute button and does not resume billing by default', () => {
    const full = buildRefundConfirmation({
      action: 'full',
      name: '월간전액환불테스트',
      email: 'pay-refund-month-20261210@localhost.invalid',
      planLabel: '월간 PRO',
      originalAmount: 4000,
      refundedAmount: 0,
      amount: 4000,
      endAccess: true,
      stopRenewal: true,
      heldPoints: 100000,
    });
    expect(full.executeLabel).toBe('4,000원 전액 환불 실행');
    expect(full.lines.join('\n')).toContain('다음 정기결제 중단');
    expect(full.warning).toContain('되돌릴 수 없습니다');
  });
});
