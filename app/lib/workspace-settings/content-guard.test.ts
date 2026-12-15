import { describe, expect, it } from 'vitest';
import { guardWorkspacePayload } from '@/app/lib/workspace-settings/content-guard';

describe('guardWorkspacePayload', () => {
  it('등록 양식의 브리지 헤더 이름은 허용한다', () => {
    const result = guardWorkspacePayload('recent_excel_formats_v1', [
      {
        id: 'fmt',
        columnOrder: ['받는사람', '주소'],
        bridgeFile: {
          baseHeaders: ['받는사람'],
          courierHeaders: ['받는사람', '주소'],
          mappedBaseHeaders: ['받는사람', '받는사람주소1'],
          unknownHeaders: [],
        },
      },
    ]);
    expect(result.ok).toBe(true);
  });

  it('수취인 열이 있는 매핑표는 거절한다', () => {
    const result = guardWorkspacePayload('logistics_recent_mapping_formats_v1', [
      { id: 'bad', rows: [['받는사람', '전화번호'], ['홍길동', '01012345678']] },
    ]);
    expect(result).toMatchObject({ ok: false, reason: 'order-data' });
  });

  it('미리보기 행이 섞이면 거절한다', () => {
    const result = guardWorkspacePayload('recent_excel_formats_v1', {
      previewRows: [{ data: { 받는사람: '홍길동' } }],
    });
    expect(result).toMatchObject({ ok: false, reason: 'order-data' });
  });

  it('상품명 열 안의 전화번호와 두 번째 매핑표도 거절한다', () => {
    const result = guardWorkspacePayload('logistics_recent_mapping_formats_v1', [
      {
        id: 'ok',
        rows: [
          ['상품명', '옵션명', '상품코드'],
          ['사과', '', 'P-1'],
        ],
      },
      {
        id: 'bad',
        rows: [
          ['상품명', '옵션명', '상품코드'],
          ['010-1234-5678', '', 'P-2'],
        ],
      },
    ]);
    expect(result).toMatchObject({ ok: false, reason: 'order-data' });
  });

  it('상품명·옵션명·상품코드만 있는 매핑표는 허용한다', () => {
    const result = guardWorkspacePayload('logistics_recent_mapping_formats_v1', [
      {
        id: 'ok',
        displayName: '매핑',
        createdAt: '2026-12-08T00:00:00.000Z',
        rows: [
          ['상품명', '옵션명', '상품코드'],
          ['사과', '대', 'P-1'],
        ],
      },
    ]);
    expect(result.ok).toBe(true);
  });

  it('매핑표의 추가 열과 파일 데이터는 거절한다', () => {
    expect(
      guardWorkspacePayload('logistics_recent_mapping_formats_v1', [
        { id: 'wide', rows: [['상품명', '옵션명', '상품코드', '주소'], ['사과', '', 'P-1', '서울']] },
      ]).ok,
    ).toBe(false);
    expect(
      guardWorkspacePayload('recent_excel_formats_v1', {
        items: [{ id: 'fmt', columnOrder: ['상품명'] }],
        rawFile: 'data:application/vnd.ms-excel;base64,AAAA',
      }),
    ).toMatchObject({ ok: false, reason: 'order-data' });
  });

  it('삭제 기록이 포함된 양식 목록을 허용한다', () => {
    const result = guardWorkspacePayload('recent_excel_formats_v1', {
      items: [{ id: 'fmt', columnOrder: ['상품명'] }],
      tombstones: [{ id: 'old', deletedAt: '2026-02-01T00:00:00.000Z' }],
    });
    expect(result.ok).toBe(true);
  });
});
