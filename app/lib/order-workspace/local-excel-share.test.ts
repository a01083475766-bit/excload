import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  alignRowsFromHeader,
  detectHeaderRowIndex,
  filterNonEmptyRows,
  readFirstSheetMatrixFromArrayBuffer,
} from '@/app/lib/excel/sheet-header';
import { ExcelPreprocessPipeline } from '@/app/pipeline/preprocess/excel-preprocess-pipeline';
import { run as runOrderPipeline } from '@/app/pipeline/order/order-pipeline';
import { runMergePipeline } from '@/app/pipeline/merge/merge-pipeline';
import { canShareStandardPreviewRows } from '@/app/lib/order-reconvert';
import { BASE_HEADERS_ARRAY } from '@/app/pipeline/order/order-pipeline';
import type { TemplateBridgeFile } from '@/app/pipeline/template/types';

const template: TemplateBridgeFile = {
  baseHeaders: [...BASE_HEADERS_ARRAY],
  courierHeaders: ['수취인', '주소', '상품', '수량', '상품코드', '보내는분성명'],
  mappedBaseHeaders: ['받는사람', '받는사람주소1', '상품명', '수량', '상품코드', '보내는사람'],
  unknownHeaders: [],
};

function fakeWorkbook(rows: string[][]): ArrayBuffer {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '주문');
  const written = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer | Uint8Array;
  const bytes = written instanceof ArrayBuffer
    ? new Uint8Array(written)
    : new Uint8Array(written.buffer, written.byteOffset, written.byteLength);
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

describe('가짜 엑셀 로컬 변환 공유 경로', () => {
  it('같은 수취인의 다른 상품·수량을 별개 행으로 변환하고 출처 번호로 연결한다', async () => {
    const buffer = fakeWorkbook([
      ['수취인', '받는사람주소1', '상품명', '수량', '상품코드'],
      ['테스트수취', '서울시 테스트구 1', '테스트상품A', '1', 'SKU-A'],
      ['테스트수취', '서울시 테스트구 1', '테스트상품B', '2', 'SKU-B'],
      ['테스트수취', '서울시 테스트구 1', '테스트상품A', '1', 'SKU-A'],
    ]);
    const raw = readFirstSheetMatrixFromArrayBuffer(buffer);
    const filtered = filterNonEmptyRows(raw);
    const aligned = alignRowsFromHeader(filtered, detectHeaderRowIndex(filtered));
    const clean = new ExcelPreprocessPipeline().run(aligned);
    expect(clean.rows).toHaveLength(3);

    const fetchCalls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchCalls.push(String(input));
      throw new Error('AI mapping must not run');
    }) as typeof fetch;

    try {
      const stage2 = await runOrderPipeline(clean, 'local-excel-share-1');
      const merged = await runMergePipeline({
        template,
        orderData: stage2,
        fixedInput: { 보내는분성명: '기기발송' },
      });
      const ids = stage2.rows.map((_, index) => `11111111-1111-4111-8111-11111111111${index}`);
      expect(stage2.rows).toHaveLength(3);
      expect(stage2.rows[0]?.상품명).toBe('테스트상품A');
      expect(stage2.rows[1]?.상품명).toBe('테스트상품B');
      expect(stage2.rows[0]?.수량).toBe('1');
      expect(stage2.rows[1]?.수량).toBe('2');
      expect(stage2.rows[2]?.상품명).toBe('테스트상품A');
      expect(stage2.rows[0]?.받는사람).toBe(stage2.rows[1]?.받는사람);
      expect(merged.sourceRowIndexes).toEqual([0, 1, 2]);
      expect(canShareStandardPreviewRows({
        template,
        standardRowIds: ids,
        sourceRowIndexes: merged.sourceRowIndexes,
        standardRows: stage2.rows,
        previewRows: merged.previewRows,
      })).toBe(true);
      expect(canShareStandardPreviewRows({
        template,
        standardRowIds: ids,
        sourceRowIndexes: undefined,
        standardRows: stage2.rows,
        previewRows: merged.previewRows,
      })).toBe(false);
      expect(merged.previewRows[0]?.상품).toBe('테스트상품A');
      expect(merged.previewRows[1]?.수량).toBe('2');
      expect(merged.previewRows[0]?.상품코드).toBe('SKU-A');
      expect(merged.previewRows[0]?.보내는분성명).toBe('기기발송');
      expect(stage2.rows[0]?.보내는사람 ?? '').toBe('');
      expect(fetchCalls).toEqual([]);
      expect(new Set(ids).size).toBe(3);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
