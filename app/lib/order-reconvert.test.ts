import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASE_HEADERS_ARRAY } from '@/app/pipeline/order/order-pipeline';
import type { TemplateBridgeFile } from '@/app/pipeline/template/types';
import {
  applyOrderFactEdit,
  outputOverridesWithoutOrderFacts,
  projectCustomColumnsOntoPreview,
  linkPreviewRowsFromMerge,
  canShareStandardPreviewRows,
  reconvertStandardPreview,
  standardPreviewIdentityAligns,
} from '@/app/lib/order-reconvert';
import {
  previewChunkLengthsMatch,
  pruneOrderSnapshotsForRowIds,
  registerCustomColumnsForPreviewChunk,
  registerOrderSnapshotsForPreviewChunk,
} from '@/app/lib/order-standard-row-snapshot';
import {
  clearPreviewWorkspace,
  loadPreviewWorkspace,
  savePreviewWorkspace,
} from '@/app/lib/preview-workspace-session';

const memory = new Map<string, string>();

function installSessionStorage(setItem: (key: string, value: string) => void = (key, value) => {
  memory.set(key, value);
}) {
  memory.clear();
  vi.stubGlobal('window', {});
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem,
    removeItem: (key: string) => {
      memory.delete(key);
    },
    get length() {
      return memory.size;
    },
    key: (index: number) => [...memory.keys()][index] ?? null,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  memory.clear();
});

function bridge(
  courierHeaders: string[],
  mappedBaseHeaders: (string | null)[],
): TemplateBridgeFile {
  return {
    baseHeaders: [...BASE_HEADERS_ARRAY],
    courierHeaders,
    mappedBaseHeaders,
    unknownHeaders: [],
  };
}

const cj = bridge(
  ['수취인', '주소', '상품', '수량', '배송요청', '보내는분성명', '메모'],
  ['받는사람', '받는사람주소1', '상품명', '수량', '배송메시지', '보내는사람', null],
);
const lotte = bridge(
  ['받으실분', '배송지', '품명', '개수', '전달사항', '송하인'],
  ['받는사람', '받는사람주소1', '상품명', '수량', '배송메시지', '보내는사람'],
);

function snapshot(partial: Record<string, string>): Record<string, string> {
  return { ...partial };
}

describe('표준 주문 행 보존과 양식 재변환', () => {
  it('출처 번호가 없으면 수취인 정보가 같아도 공유 연결하지 않는다', () => {
    const ids = ['11111111-1111-4111-8111-111111111111'];
    const standard = [snapshot({ 받는사람: '김1', 받는사람주소1: '서울1', 상품명: '사과', 수량: '1' })];
    const preview = [{ 수취인: '김1', 주소: '서울1', 상품: '사과', 수량: '1' }];
    expect(canShareStandardPreviewRows({
      template: cj,
      standardRowIds: ids,
      sourceRowIndexes: undefined,
      standardRows: standard,
      previewRows: preview,
    })).toBe(false);
    expect(standardPreviewIdentityAligns(cj, standard, preview)).toBe(true);
  });

  it('같은 수취인이라도 상품이 다르거나 수량이 다르면 수취인만으로 같은 행으로 보지 않는다', () => {
    const ids = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ];
    const sameRecipientDifferentProduct = [
      snapshot({ 받는사람: '김하나', 받는사람전화1: '01011112222', 받는사람주소1: '서울시 테스트구 1', 상품명: '사과', 수량: '1' }),
      snapshot({ 받는사람: '김하나', 받는사람전화1: '01011112222', 받는사람주소1: '서울시 테스트구 1', 상품명: '배', 수량: '1' }),
    ];
    const sameRecipientDifferentQty = [
      snapshot({ 받는사람: '김하나', 받는사람주소1: '서울시 테스트구 1', 상품명: '사과', 수량: '1' }),
      snapshot({ 받는사람: '김하나', 받는사람주소1: '서울시 테스트구 1', 상품명: '사과', 수량: '2' }),
    ];
    const identicalDisplay = [
      snapshot({ 받는사람: '김하나', 받는사람주소1: '서울시 테스트구 1', 상품명: '사과', 수량: '1', 주문번호: 'A-1' }),
      snapshot({ 받는사람: '김하나', 받는사람주소1: '서울시 테스트구 1', 상품명: '사과', 수량: '1', 주문번호: 'A-2' }),
    ];
    const previewOf = (rows: Record<string, string>[]) =>
      rows.map((row) => ({
        수취인: row.받는사람 ?? '',
        주소: row.받는사람주소1 ?? '',
        상품: row.상품명 ?? '',
        수량: row.수량 ?? '',
      }));

    expect(canShareStandardPreviewRows({
      template: cj,
      standardRowIds: ids,
      sourceRowIndexes: undefined,
      standardRows: sameRecipientDifferentProduct,
      previewRows: previewOf(sameRecipientDifferentProduct),
    })).toBe(false);
    expect(standardPreviewIdentityAligns(
      cj,
      sameRecipientDifferentProduct,
      previewOf(sameRecipientDifferentProduct).reverse(),
    )).toBe(false);

    expect(canShareStandardPreviewRows({
      template: cj,
      standardRowIds: ids,
      sourceRowIndexes: undefined,
      standardRows: sameRecipientDifferentQty,
      previewRows: previewOf(sameRecipientDifferentQty),
    })).toBe(false);

    expect(standardPreviewIdentityAligns(cj, identicalDisplay, previewOf(identicalDisplay))).toBe(true);
    expect(canShareStandardPreviewRows({
      template: cj,
      standardRowIds: ids,
      sourceRowIndexes: undefined,
      standardRows: identicalDisplay,
      previewRows: previewOf(identicalDisplay),
    })).toBe(false);
    expect(canShareStandardPreviewRows({
      template: cj,
      standardRowIds: ids,
      sourceRowIndexes: [0, 1],
      standardRows: identicalDisplay,
      previewRows: previewOf(identicalDisplay),
    })).toBe(true);
  });

  it('출처 번호가 순서대로면 묶음배송·정렬 후에도 신규 청크를 별개 행으로 연결한다', () => {
    const bundle = [
      snapshot({ 받는사람: '김하나', 받는사람주소1: '서울', 상품명: '사과', 수량: '1', 묶음배송번호: 'B-9' }),
      snapshot({ 받는사람: '김하나', 받는사람주소1: '서울', 상품명: '배', 수량: '2', 묶음배송번호: 'B-9' }),
    ];
    const ids = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ];
    expect(canShareStandardPreviewRows({
      template: cj,
      standardRowIds: ids,
      sourceRowIndexes: [0, 1],
      standardRows: bundle,
      previewRows: [
        { 수취인: '김하나', 주소: '서울', 상품: '사과', 수량: '1' },
        { 수취인: '김하나', 주소: '서울', 상품: '배', 수량: '2' },
      ],
    })).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });

  it('같은 상품명과 수량이어도 출처 번호가 어긋나면 연결하지 않는다', () => {
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    expect(linkPreviewRowsFromMerge({
      standardRowIds: ids,
      sourceRowIndexes: [0, 1],
      previewCount: 2,
    })).toBe(true);
    expect(linkPreviewRowsFromMerge({
      standardRowIds: ids,
      sourceRowIndexes: [1, 0],
      previewCount: 2,
    })).toBe(false);
    expect(linkPreviewRowsFromMerge({
      standardRowIds: ids,
      sourceRowIndexes: [0],
      previewCount: 2,
    })).toBe(false);
    expect(linkPreviewRowsFromMerge({
      standardRowIds: ids,
      sourceRowIndexes: undefined,
      previewCount: 2,
    })).toBe(false);
  });

  it('수취인 순서가 바뀌면 표준 행과 미리보기를 연결하지 않는다', () => {
    const rows = [
      snapshot({ 받는사람: '김1', 받는사람주소1: '서울1', 상품명: '사과', 수량: '1' }),
      snapshot({ 받는사람: '김2', 받는사람주소1: '서울2', 상품명: '배', 수량: '2' }),
    ];
    const aligned = [
      { 수취인: '김1', 주소: '서울1', 상품: '사과', 수량: '1' },
      { 수취인: '김2', 주소: '서울2', 상품: '배', 수량: '2' },
    ];
    const swapped = [aligned[1]!, aligned[0]!];
    expect(standardPreviewIdentityAligns(cj, rows, aligned)).toBe(true);
    expect(standardPreviewIdentityAligns(cj, rows, swapped)).toBe(false);
    expect(standardPreviewIdentityAligns(bridge(['메모'], [null]), rows, [{ 메모: '김1' }, { 메모: '김2' }])).toBe(false);
  });

  it('행 수가 다르면 스냅샷을 섞지 않고, 같은 길이면 rowId를 유지한다', () => {
    const existing = { keep: snapshot({ 상품명: '기존' }) };
    expect(previewChunkLengthsMatch(['a'], [])).toBe(false);
    expect(registerOrderSnapshotsForPreviewChunk(existing, ['a', 'b'], [{ 상품명: '하나' }])).toEqual(
      existing,
    );
    const next = registerOrderSnapshotsForPreviewChunk(existing, ['a', 'b'], [
      snapshot({ 상품명: '하나' }),
      snapshot({ 상품명: '둘' }),
    ]);
    expect(next.keep?.상품명).toBe('기존');
    expect(next.a?.상품명).toBe('하나');
    expect(next.b?.상품명).toBe('둘');
  });

  it('삭제한 주문은 재변환에 포함되지 않고 수취인·주소·상품·수량은 유지된다', async () => {
    const snapshots = registerOrderSnapshotsForPreviewChunk({}, ['r1', 'r2'], [
      snapshot({ 받는사람: '김하나', 받는사람주소1: '서울', 상품명: '사과', 수량: '2' }),
      snapshot({ 받는사람: '이둘', 받는사람주소1: '부산', 상품명: '배', 수량: '1' }),
    ]);
    const kept = pruneOrderSnapshotsForRowIds(snapshots, ['r2']);
    const result = await reconvertStandardPreview({
      template: cj,
      rowIds: ['r1'],
      snapshots: kept,
      fixedInput: {},
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.previewRows).toHaveLength(1);
    expect(result.previewRows[0]).toMatchObject({
      수취인: '김하나',
      주소: '서울',
      상품: '사과',
      수량: '2',
    });
    expect(kept.r2).toBeUndefined();
  });

  it('표준 행이 없으면 실패로 끝난다', async () => {
    const result = await reconvertStandardPreview({
      template: cj,
      rowIds: ['missing'],
      snapshots: {},
      fixedInput: {},
    });
    expect(result).toEqual({ ok: false, reason: 'insufficient' });
  });

  it('양식을 바꿔도 주문 건수와 주문 사실이 유지되고 고정입력은 한 번만 적용된다', async () => {
    const snapshots = {
      r1: snapshot({
        받는사람: '김하나',
        받는사람주소1: '서울',
        상품명: '사과',
        수량: '2',
        배송메시지: '문 앞',
        보내는사람: '',
      }),
    };
    const fixed = { 보내는분성명: '고정발송', 배송요청: '추가문구' };
    const first = await reconvertStandardPreview({
      template: cj,
      rowIds: ['r1'],
      snapshots,
      fixedInput: fixed,
    });
    const second = await reconvertStandardPreview({
      template: cj,
      rowIds: ['r1'],
      snapshots,
      fixedInput: fixed,
    });
    const switched = await reconvertStandardPreview({
      template: lotte,
      rowIds: ['r1'],
      snapshots,
      fixedInput: { 송하인: '모바일발송', 전달사항: '모바일문구' },
    });
    expect(first.ok && second.ok && switched.ok).toBe(true);
    if (!first.ok || !second.ok || !switched.ok) return;
    expect(first.previewRows).toEqual(second.previewRows);
    expect(first.previewRows[0]?.보내는분성명).toBe('고정발송');
    expect(first.previewRows[0]?.배송요청).toBe('문 앞');
    expect(snapshots.r1?.보내는사람).toBe('');
    expect(snapshots.r1?.배송메시지).toBe('문 앞');
    expect(switched.previewRows[0]).toMatchObject({
      받으실분: '김하나',
      배송지: '서울',
      품명: '사과',
      개수: '2',
      전달사항: '문 앞',
      송하인: '모바일발송',
    });
  });

  it('주문 자체 수정은 표준 행에 반영하고 출력 수정은 양식별로 남긴다', () => {
    const snapshots = { r1: snapshot({ 받는사람: '김하나', 상품명: '사과', 수량: '1' }) };
    const edited = applyOrderFactEdit(snapshots, 'r1', '받는사람', '김수정');
    const ignored = applyOrderFactEdit(edited, 'r1', '보내는사람', '바꾸면안됨');
    expect(edited.r1?.받는사람).toBe('김수정');
    expect(ignored.r1?.보내는사람).toBeUndefined();
    const stripped = outputOverridesWithoutOrderFacts(
      { r1: { 수취인: '김수정', 보내는분성명: '화면발송인', 메모: '출력만' } },
      cj,
    );
    expect(stripped.r1).toEqual({ 보내는분성명: '화면발송인', 메모: '출력만' });
  });

  it('같은 헤더명이라도 파일별 값이 다르면 미리보기에 넣지 않고 보존 대상으로 남긴다', () => {
    const projected = projectCustomColumnsOntoPreview(
      { 수취인: '김하나', 메모: '' },
      cj,
      [
        { sourceKey: 'a.xls\u001f메모', header: '메모', value: '오전' },
        { sourceKey: 'b.xls\u001f메모', header: '메모', value: '오후' },
        { sourceKey: 'a.xls\u001f내부코드', header: '내부코드', value: 'KEEP' },
      ],
    );
    expect(projected.data.메모).toBe('');
    expect(projected.ambiguousHeaders).toEqual(['메모']);
    expect(projected.unusedHeaders).toEqual(['내부코드']);

    const single = projectCustomColumnsOntoPreview({ 메모: '' }, cj, [
      { sourceKey: 'a.xls\u001f메모', header: '메모', value: '오전' },
    ]);
    expect(single.data.메모).toBe('오전');
    expect(single.unusedHeaders).toEqual([]);
  });

  it('사용자 열은 행 id와 함께 누적되고 다른 행을 덮지 않는다', () => {
    const first = registerCustomColumnsForPreviewChunk({}, ['r1'], [
      [{ sourceKey: 'a\u001f메모', header: '메모', value: '하나' }],
    ]);
    const both = registerCustomColumnsForPreviewChunk(first, ['r2'], [
      [{ sourceKey: 'b\u001f메모', header: '메모', value: '둘' }],
    ]);
    expect(both.r1?.[0]?.value).toBe('하나');
    expect(both.r2?.[0]?.sourceKey).toBe('b\u001f메모');
    expect(registerCustomColumnsForPreviewChunk(both, ['r3'], [[], []])).toEqual(both);
  });

  it('기존 행을 지우거나 파일을 이어서 첨부해도 이전 스냅샷과 섞지 않는다', () => {
    const existing = registerOrderSnapshotsForPreviewChunk({}, ['old-1', 'old-2'], [
      snapshot({ 받는사람: '기존1', 상품명: '사과', 수량: '1' }),
      snapshot({ 받는사람: '기존2', 상품명: '배', 수량: '1' }),
    ]);
    const afterDelete = pruneOrderSnapshotsForRowIds(existing, ['old-1']);
    const afterAppend = registerOrderSnapshotsForPreviewChunk(afterDelete, ['new-1'], [
      snapshot({ 받는사람: '신규', 상품명: '감', 수량: '3' }),
    ]);
    expect(afterAppend['old-2']?.상품명).toBe('배');
    expect(afterAppend['new-1']?.상품명).toBe('감');
    expect(afterAppend['old-1']).toBeUndefined();
    expect(Object.keys(afterAppend)).toHaveLength(2);
  });

  it('사용자 지정 열 매핑과 상품코드 변환 후에도 출처 번호가 있으면 연결한다', () => {
    const custom = bridge(
      ['받으실분', '배송지', '품명', '개수', '코드', '송하인'],
      ['받는사람', '받는사람주소1', '상품명', '수량', '상품코드', '보내는사람'],
    );
    const ids = ['11111111-1111-4111-8111-111111111111'];
    const standard = [snapshot({
      받는사람: '테스트수취',
      받는사람주소1: '서울',
      상품명: '변환후상품',
      수량: '2',
      상품코드: 'SKU-2',
      보내는사람: '',
    })];
    expect(canShareStandardPreviewRows({
      template: custom,
      standardRowIds: ids,
      sourceRowIndexes: [0],
      standardRows: standard,
      previewRows: [{ 받으실분: '테스트수취', 배송지: '서울', 품명: '변환후상품', 개수: '2', 코드: 'SKU-2', 송하인: '고정발송' }],
    })).toBe(true);
    expect(canShareStandardPreviewRows({
      template: custom,
      standardRowIds: ids,
      sourceRowIndexes: undefined,
      standardRows: standard,
      previewRows: [{ 받으실분: '테스트수취', 배송지: '서울', 품명: '변환후상품', 개수: '2', 코드: 'SKU-2', 송하인: '고정발송' }],
    })).toBe(false);
  });
});

describe('미리보기 세션에 표준 주문 행 복원', () => {
  it('계정별로 표준 행을 저장하고 다른 계정에서는 읽히지 않는다', () => {
    installSessionStorage();
    savePreviewWorkspace('order-convert', 'user-a', {
      previewRows: [{ rowId: 'r1', data: { 수취인: '김하나' } }],
      userOverrides: {},
      courierHeaders: ['수취인'],
      sortConfig: null,
      orderStandardRowsByRowId: { r1: { 받는사람: '김하나' } },
      customColumnsByRowId: { r1: [{ sourceKey: 'a\u001f메모', header: '메모', value: '오전' }] },
      outputOverridesByTemplateId: { cj: { r1: { 보내는분성명: '고정' } } },
      activeTemplateId: 'cj',
    });
    savePreviewWorkspace('order-convert', 'user-b', {
      previewRows: [{ rowId: 'r9', data: { 수취인: '이둘' } }],
      userOverrides: {},
      courierHeaders: ['수취인'],
      sortConfig: null,
      orderStandardRowsByRowId: { r9: { 받는사람: '이둘' } },
    });
    const a = loadPreviewWorkspace('order-convert', 'user-a');
    const b = loadPreviewWorkspace('order-convert', 'user-b');
    expect(a?.orderStandardRowsByRowId?.r1?.받는사람).toBe('김하나');
    expect(a?.customColumnsByRowId?.r1?.[0]?.value).toBe('오전');
    expect(a?.outputOverridesByTemplateId?.cj?.r1?.보내는분성명).toBe('고정');
    expect(a?.activeTemplateId).toBe('cj');
    expect(b?.orderStandardRowsByRowId?.r1).toBeUndefined();
    expect(b?.orderStandardRowsByRowId?.r9?.받는사람).toBe('이둘');
  });

  it('용량 초과로 저장이 실패하면 기존 세션을 지우지 않는다', () => {
    installSessionStorage();
    savePreviewWorkspace('order-convert', 'user-a', {
      previewRows: [{ rowId: 'r1', data: { 수취인: '김하나' } }],
      userOverrides: {},
      courierHeaders: ['수취인'],
      sortConfig: null,
      orderStandardRowsByRowId: { r1: { 받는사람: '김하나' } },
    });
    const setItem = () => {
      throw new Error('quota');
    };
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem,
      removeItem: (key: string) => {
        memory.delete(key);
      },
    });
    savePreviewWorkspace('order-convert', 'user-a', {
      previewRows: [{ rowId: 'r1', data: { 수취인: '덮이면안됨' } }],
      userOverrides: {},
      courierHeaders: ['수취인'],
      sortConfig: null,
      orderStandardRowsByRowId: { r1: { 받는사람: '덮이면안됨' } },
    });
    expect(loadPreviewWorkspace('order-convert', 'user-a')?.previewRows[0]?.data.수취인).toBe('김하나');
  });

  it('미리보기에 없는 표준 행은 복원하지 않는다', () => {
    installSessionStorage();
    savePreviewWorkspace('order-convert', 'user-a', {
      previewRows: [{ rowId: 'r1', data: { 수취인: '김하나' } }],
      userOverrides: {},
      courierHeaders: ['수취인'],
      sortConfig: null,
      orderStandardRowsByRowId: {
        r1: { 받는사람: '김하나' },
        gone: { 받는사람: '삭제됨' },
      },
    });
    const loaded = loadPreviewWorkspace('order-convert', 'user-a');
    expect(loaded?.orderStandardRowsByRowId?.gone).toBeUndefined();
    expect(loaded?.orderStandardRowsByRowId?.r1?.받는사람).toBe('김하나');
    clearPreviewWorkspace('order-convert', 'user-a');
    expect(loadPreviewWorkspace('order-convert', 'user-a')).toBeNull();
  });
});
