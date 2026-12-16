import { describe, expect, it } from 'vitest';
import { reconvertStandardPreview } from '@/app/lib/order-reconvert';
import { buildShareableStandardRowsFromDirectInput } from '@/app/lib/order-workspace/direct-share';
import { buildDirectPreviewRowsFromStandardRows } from '@/app/lib/user-custom-format-direct-base-mapping';
import type { TemplateBridgeFile } from '@/app/pipeline/template/types';

const template = {
  courierHeaders: ['수취인', '주소', '상품', '수량'],
  mappedBaseHeaders: [null, null, null, null],
  directHeaderMappings: {
    수취인: '받는사람',
    주소: '받는사람주소1',
    상품: '상품명',
    수량: '수량',
  },
  directBaseHeaderMappings: {
    수취인: '받는사람',
    주소: '받는사람주소1',
    상품: '상품명',
    수량: '수량',
  },
} as unknown as TemplateBridgeFile;

describe('직접 지정 양식 공유 스냅샷', () => {
  it('입력 열을 기준헤더 스냅샷으로 바꾼다', () => {
    const rows = buildShareableStandardRowsFromDirectInput({
      headers: ['받는사람', '받는사람주소1', '상품명', '수량'],
      rows: [
        ['테스트수취1', '서울시 테스트구 1', '테스트상품A', '1'],
        ['테스트수취2', '서울시 테스트구 2', '테스트상품B', '2'],
      ],
      template,
    });
    expect(rows).toHaveLength(2);
    expect(rows?.[0]).toMatchObject({
      받는사람: '테스트수취1',
      받는사람주소1: '서울시 테스트구 1',
      상품명: '테스트상품A',
      수량: '1',
    });
  });

  it('같은 수취인·주소라도 상품과 수량이 다르면 별개 표준 행으로 남긴다', () => {
    const rows = buildShareableStandardRowsFromDirectInput({
      headers: ['받는사람', '받는사람전화1', '받는사람주소1', '상품명', '수량', '상품코드'],
      rows: [
        ['테스트수취', '01000000001', '서울시 테스트구 1', '테스트상품A', '1', 'SKU-A'],
        ['테스트수취', '01000000001', '서울시 테스트구 1', '테스트상품B', '2', 'SKU-B'],
      ],
      template,
    });
    expect(rows).toHaveLength(2);
    expect(rows?.[0]?.상품명).toBe('테스트상품A');
    expect(rows?.[1]?.상품명).toBe('테스트상품B');
    expect(rows?.[0]?.수량).toBe('1');
    expect(rows?.[1]?.수량).toBe('2');
    expect(rows?.[0]?.상품코드).toBe('SKU-A');
    expect(rows?.[1]?.상품코드).toBe('SKU-B');
  });

  it('고정 입력값과 기기별 발송인 정보는 표준 스냅샷에 넣지 않는다', () => {
    const mappedTemplate = {
      ...template,
      courierHeaders: ['수취인', '주소', '상품', '수량', '보내는분성명', '상품코드'],
      mappedBaseHeaders: [null, null, null, null, null, null],
      directHeaderMappings: {
        수취인: '받는사람',
        주소: '받는사람주소1',
        상품: '상품명',
        수량: '수량',
        보내는분성명: null,
        상품코드: '상품코드',
      },
      directBaseHeaderMappings: {
        수취인: '받는사람',
        주소: '받는사람주소1',
        상품: '상품명',
        수량: '수량',
        보내는분성명: null,
        상품코드: '상품코드',
      },
    } as unknown as TemplateBridgeFile;
    const snapshots = buildShareableStandardRowsFromDirectInput({
      headers: ['받는사람', '받는사람주소1', '상품명', '수량', '상품코드'],
      rows: [['테스트수취', '서울시 테스트구 1', '테스트상품A', '3', 'SKU-9']],
      template: mappedTemplate,
    });
    expect(snapshots?.[0]).toMatchObject({
      받는사람: '테스트수취',
      상품명: '테스트상품A',
      수량: '3',
      상품코드: 'SKU-9',
    });
    expect(snapshots?.[0]?.보내는사람 ?? '').toBe('');

    const pcPreview = buildDirectPreviewRowsFromStandardRows(
      snapshots ?? [],
      mappedTemplate,
      { 보내는분성명: '피씨발송' },
    );
    const mobilePreview = buildDirectPreviewRowsFromStandardRows(
      snapshots ?? [],
      mappedTemplate,
      { 보내는분성명: '모바일발송' },
    );
    expect(pcPreview[0]?.보내는분성명).toBe('피씨발송');
    expect(mobilePreview[0]?.보내는분성명).toBe('모바일발송');
    expect(pcPreview[0]?.상품).toBe('테스트상품A');
    expect(pcPreview[0]?.수량).toBe('3');
    expect(pcPreview[0]?.상품코드).toBe('SKU-9');
    expect(snapshots?.[0]?.보내는사람 ?? '').toBe('');
  });

  it('다른 기기에서 표준 주문을 재구성할 때 분석 API를 호출하지 않는다', async () => {
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      throw new Error('network should not be used');
    }) as typeof fetch;
    try {
      const result = await reconvertStandardPreview({
        template: {
          baseHeaders: ['받는사람', '받는사람주소1', '상품명', '수량', '상품코드', '보내는사람'],
          courierHeaders: ['수취인', '주소', '상품', '수량', '보내는분성명'],
          mappedBaseHeaders: ['받는사람', '받는사람주소1', '상품명', '수량', '보내는사람'],
          unknownHeaders: [],
        },
        rowIds: ['11111111-1111-4111-8111-111111111111'],
        snapshots: {
          '11111111-1111-4111-8111-111111111111': {
            받는사람: '테스트수취',
            받는사람주소1: '서울시 테스트구 1',
            상품명: '테스트상품A',
            수량: '2',
            상품코드: 'SKU-1',
            보내는사람: '',
          },
        },
        fixedInput: { 보내는분성명: '다른기기발송' },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.previewRows[0]).toMatchObject({
        수취인: '테스트수취',
        상품: '테스트상품A',
        수량: '2',
        보내는분성명: '다른기기발송',
      });
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
