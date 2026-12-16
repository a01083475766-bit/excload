/**
 * 사용자 지정(직접 열 지정) 양식의 변환 결과를 공통 주문 스냅샷으로 만듭니다.
 * AI 호출이나 포인트 차감은 하지 않습니다.
 */

import { BASE_HEADERS } from '@/app/pipeline/base/base-headers';
import type { TemplateBridgeFile } from '@/app/pipeline/template/types';
import {
  buildStandardRowsFromBaseHeaderMatrix,
  resolveDirectBaseHeaderMappings,
} from '@/app/lib/user-custom-format-direct-base-mapping';

const BASE_HEADER_SET = new Set<string>(BASE_HEADERS);

export function templateUsesDirectHeaderMappings(
  template: TemplateBridgeFile | null | undefined,
): boolean {
  return Boolean(
    template?.directHeaderMappings && Object.keys(template.directHeaderMappings).length > 0,
  );
}

function headerIndex(headers: readonly string[], name: string): number {
  const exact = headers.indexOf(name);
  if (exact >= 0) return exact;
  const trimmed = name.trim();
  return headers.findIndex((header) => header.trim() === trimmed);
}

/** 직접 지정 양식 입력 행을 기준헤더 스냅샷으로 바꿉니다. 행 수가 다르면 null. */
export function buildShareableStandardRowsFromDirectInput(input: {
  headers: readonly string[];
  rows: readonly (readonly string[])[];
  template: TemplateBridgeFile;
}): Record<string, string>[] | null {
  if (input.rows.length === 0) return [];
  const matrixRows = buildStandardRowsFromBaseHeaderMatrix(
    input.headers,
    input.rows.map((row) => [...row]),
  );
  const baseMappings = resolveDirectBaseHeaderMappings(input.template);
  const standardRows = matrixRows.map((matrixRow, index) => {
    const source = input.rows[index] ?? [];
    const standard: Record<string, string> = {};
    for (const [header, value] of Object.entries(matrixRow)) {
      if (BASE_HEADER_SET.has(header) && value) standard[header] = value;
    }
    for (const courierHeader of input.template.courierHeaders) {
      const baseHeader = baseMappings[courierHeader];
      if (!baseHeader) continue;
      const sourceHeader = input.template.directHeaderMappings?.[courierHeader];
      let value = '';
      if (sourceHeader) {
        const column = headerIndex(input.headers, sourceHeader);
        if (column >= 0) value = String(source[column] ?? '').trim();
      }
      if (!value) value = String(matrixRow[baseHeader] ?? '').trim();
      if (value && !standard[baseHeader]) standard[baseHeader] = value;
    }
    return standard;
  });
  if (standardRows.length !== input.rows.length) return null;
  return standardRows;
}
