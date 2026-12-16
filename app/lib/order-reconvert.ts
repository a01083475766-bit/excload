/**
 * 이미 분석된 표준 주문 행으로 현재 양식의 미리보기를 다시 만듭니다.
 * 분석 API, AI, 포인트 차감은 호출하지 않습니다.
 */

import type { TemplateBridgeFile } from '@/app/pipeline/template/types';
import {
  BASE_HEADERS_ARRAY,
  type CustomColumnCell,
  type OrderStandardFile,
} from '@/app/pipeline/order/order-pipeline';
import { runMergePipeline } from '@/app/pipeline/merge/merge-pipeline';
import type { OrderStandardRowsByRowId } from '@/app/lib/order-standard-row-snapshot';

/** 주문 자체에 해당하는 기준헤더. 그 외 수정은 출력용으로 남깁니다. */
export const ORDER_FACT_BASE_HEADERS = [
  '받는사람',
  '받는사람전화1',
  '받는사람전화2',
  '받는사람우편번호',
  '받는사람주소1',
  '받는사람주소2',
  '상품명',
  '수량',
  '배송메시지',
] as const;

const ORDER_FACT_SET = new Set<string>(ORDER_FACT_BASE_HEADERS);

export function isOrderFactBaseHeader(header: string | null | undefined): boolean {
  return Boolean(header && ORDER_FACT_SET.has(header));
}

export function mappedBaseHeaderForCourierHeader(
  template: TemplateBridgeFile | null | undefined,
  courierHeader: string,
): string | null {
  if (!template) return null;
  const index = template.courierHeaders.indexOf(courierHeader);
  if (index < 0) return null;
  return template.mappedBaseHeaders[index] ?? null;
}

export function applyOrderFactEdit(
  snapshots: OrderStandardRowsByRowId,
  rowId: string,
  baseHeader: string,
  value: string,
): OrderStandardRowsByRowId {
  if (!isOrderFactBaseHeader(baseHeader)) return snapshots;
  const current = snapshots[rowId];
  if (!current) return snapshots;
  return {
    ...snapshots,
    [rowId]: { ...current, [baseHeader]: value },
  };
}

/** 주문 자체 수정은 표준 행에만 남기고, 양식 출력 수정만 되돌립니다. */
export function outputOverridesWithoutOrderFacts(
  overrides: Record<string, Record<string, string>>,
  template: TemplateBridgeFile | null | undefined,
  snapshots?: OrderStandardRowsByRowId,
): Record<string, Record<string, string>> {
  if (!template) return overrides;
  const next: Record<string, Record<string, string>> = {};
  for (const [rowId, cells] of Object.entries(overrides)) {
    const kept: Record<string, string> = {};
    for (const [header, value] of Object.entries(cells)) {
      const fact = isOrderFactBaseHeader(mappedBaseHeaderForCourierHeader(template, header));
      if (fact && (!snapshots || snapshots[rowId])) continue;
      kept[header] = value;
    }
    if (Object.keys(kept).length > 0) next[rowId] = kept;
  }
  return next;
}

/**
 * Stage3가 돌려준 출처 번호가 표준 행 순서와 같을 때만 미리보기 행 ID를 연결합니다.
 * 행 수나 셀 값이 같다는 이유만으로는 연결하지 않습니다.
 */
export function linkPreviewRowsFromMerge(input: {
  standardRowIds: readonly string[];
  sourceRowIndexes: readonly number[] | undefined;
  previewCount: number;
}): boolean {
  if (!input.sourceRowIndexes) return false;
  if (input.standardRowIds.length === 0 || input.standardRowIds.length !== input.previewCount) return false;
  if (input.sourceRowIndexes.length !== input.previewCount) return false;
  if (new Set(input.standardRowIds).size !== input.standardRowIds.length) return false;
  return input.sourceRowIndexes.every((sourceIndex, position) => sourceIndex === position);
}

const LINK_IDENTITY_FACTS = ['받는사람', '받는사람주소1', '상품명', '수량'] as const;

/**
 * 공유 연결은 Stage3 출처 번호가 표준 행 순서와 같을 때만 허용합니다.
 * 수취인·주소·상품·수량이 같아 보여도 출처가 없으면 연결하지 않습니다.
 */
export function canShareStandardPreviewRows(input: {
  template: TemplateBridgeFile | null | undefined;
  standardRowIds: readonly string[];
  sourceRowIndexes: readonly number[] | undefined;
  standardRows: readonly Record<string, string>[];
  previewRows: readonly Record<string, string>[];
}): boolean {
  void input.template;
  void input.standardRows;
  return linkPreviewRowsFromMerge({
    standardRowIds: input.standardRowIds,
    sourceRowIndexes: input.sourceRowIndexes,
    previewCount: input.previewRows.length,
  });
}

export function standardPreviewIdentityAligns(
  template: TemplateBridgeFile | null | undefined,
  standardRows: readonly Record<string, string>[],
  previewRows: readonly Record<string, string>[],
): boolean {
  if (!template || standardRows.length === 0 || standardRows.length !== previewRows.length) return false;
  const mapped = LINK_IDENTITY_FACTS.flatMap((base) => {
    const index = template.mappedBaseHeaders.indexOf(base);
    const header = index >= 0 ? template.courierHeaders[index] ?? '' : '';
    return header ? [{ base, header }] : [];
  });
  if (mapped.length === 0) return false;
  return standardRows.every((standard, index) => {
    const preview = previewRows[index] ?? {};
    return mapped.every(({ base, header }) => {
      const expected = String(standard[base] ?? '').trim();
      if (!expected) return true;
      return String(preview[header] ?? '').trim() === expected;
    });
  });
}

export function projectCustomColumnsOntoPreview(
  previewData: Record<string, string>,
  template: TemplateBridgeFile,
  cells: readonly CustomColumnCell[] | undefined,
): { data: Record<string, string>; unusedHeaders: string[]; ambiguousHeaders: string[] } {
  const data = { ...previewData };
  const unused = new Set<string>();
  const ambiguous = new Set<string>();
  const list = cells ?? [];
  const placed = new Set<string>();

  for (let i = 0; i < template.courierHeaders.length; i++) {
    const courierHeader = template.courierHeaders[i] ?? '';
    if (!courierHeader || template.mappedBaseHeaders[i] != null) continue;
    const matches = list.filter((cell) => cell.header === courierHeader);
    if (matches.length === 0) continue;
    const values = new Set(matches.map((cell) => cell.value));
    if (values.size > 1) {
      ambiguous.add(courierHeader);
      continue;
    }
    data[courierHeader] = matches[0]!.value;
    placed.add(courierHeader);
  }

  for (const cell of list) {
    if (!placed.has(cell.header) && !ambiguous.has(cell.header)) unused.add(cell.header);
  }

  return {
    data,
    unusedHeaders: [...unused],
    ambiguousHeaders: [...ambiguous],
  };
}

export type ReconvertStandardResult =
  | {
      ok: true;
      previewRows: Record<string, string>[];
      unusedCustomHeaders: string[];
      ambiguousCustomHeaders: string[];
    }
  | { ok: false; reason: 'insufficient' | 'row-count' | 'failed' };

export async function reconvertStandardPreview(params: {
  template: TemplateBridgeFile;
  rowIds: readonly string[];
  snapshots: OrderStandardRowsByRowId;
  customColumnsByRowId?: Record<string, CustomColumnCell[]>;
  fixedInput: Record<string, string>;
}): Promise<ReconvertStandardResult> {
  const { template, rowIds, snapshots, fixedInput } = params;
  const customColumnsByRowId = params.customColumnsByRowId ?? {};
  if (rowIds.length === 0 || rowIds.some((id) => !id || !snapshots[id])) {
    return { ok: false, reason: 'insufficient' };
  }

  const orderData: OrderStandardFile = {
    baseHeaders: BASE_HEADERS_ARRAY,
    rows: rowIds.map((id) => ({ ...snapshots[id]! })),
    unknownHeaders: [],
  };

  let merged;
  try {
    merged = await runMergePipeline({
      template,
      orderData,
      fixedInput,
    });
  } catch {
    return { ok: false, reason: 'failed' };
  }

  if (merged.previewRows.length !== rowIds.length) {
    return { ok: false, reason: 'row-count' };
  }

  const unused = new Set<string>();
  const ambiguous = new Set<string>();
  const previewRows = merged.previewRows.map((row, index) => {
    const projected = projectCustomColumnsOntoPreview(
      row,
      template,
      customColumnsByRowId[rowIds[index]!],
    );
    projected.unusedHeaders.forEach((header) => unused.add(header));
    projected.ambiguousHeaders.forEach((header) => ambiguous.add(header));
    return projected.data;
  });

  return {
    ok: true,
    previewRows,
    unusedCustomHeaders: [...unused],
    ambiguousCustomHeaders: [...ambiguous],
  };
}
