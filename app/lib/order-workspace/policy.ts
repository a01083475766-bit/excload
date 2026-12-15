import { BASE_HEADERS_ARRAY } from '@/app/pipeline/order/order-pipeline';
import { COURIER_WORKSPACE_KIND } from '@/app/lib/order-workspace/crypto';

const BASE_HEADER_SET = new Set<string>(BASE_HEADERS_ARRAY);
const ROW_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_CELL = 500;
const MAX_CUSTOM = 40;

export type OrderCustomCell = {
  sourceKey: string;
  header: string;
  value: string;
};

export type OrderMutationRow = {
  rowId: string;
  expectedRevision?: number;
  standardRow?: Record<string, string>;
  customColumns?: OrderCustomCell[];
};

export type OrderMutationInput = {
  kind: string;
  requestId: string;
  operation: 'append' | 'patch' | 'delete';
  rows: OrderMutationRow[];
  issuedAt?: string;
  workspaceGeneration?: number;
};

export function assertCourierKind(kind: string): void {
  if (kind !== COURIER_WORKSPACE_KIND) {
    throw new OrderWorkspaceInputError('지원하지 않는 작업공간 유형입니다.');
  }
}

export class OrderWorkspaceInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrderWorkspaceInputError';
  }
}

export function assertRequestId(requestId: string): void {
  if (!/^[A-Za-z0-9:_-]{8,80}$/.test(requestId)) {
    throw new OrderWorkspaceInputError('요청 식별자가 올바르지 않습니다.');
  }
}

export function assertRowId(rowId: string): void {
  if (!ROW_ID_PATTERN.test(rowId)) {
    throw new OrderWorkspaceInputError('주문 행 ID가 올바르지 않습니다.');
  }
}

export function assertStandardRow(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new OrderWorkspaceInputError('표준 주문 행 형식이 올바르지 않습니다.');
  }
  const out: Record<string, string> = {};
  for (const [key, cell] of Object.entries(value)) {
    if (!BASE_HEADER_SET.has(key) || typeof cell !== 'string' || cell.length > MAX_CELL) {
      throw new OrderWorkspaceInputError('표준 주문 행에 허용되지 않은 값이 있습니다.');
    }
    out[key] = cell;
  }
  return out;
}

export function assertCustomColumns(value: unknown): OrderCustomCell[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > MAX_CUSTOM) {
    throw new OrderWorkspaceInputError('사용자 정의 열 형식이 올바르지 않습니다.');
  }
  return value.map((cell) => {
    if (!cell || typeof cell !== 'object') {
      throw new OrderWorkspaceInputError('사용자 정의 열 형식이 올바르지 않습니다.');
    }
    const item = cell as Partial<OrderCustomCell>;
    if (
      typeof item.sourceKey !== 'string' ||
      typeof item.header !== 'string' ||
      typeof item.value !== 'string' ||
      item.sourceKey.length > 200 ||
      item.header.length > 80 ||
      item.value.length > MAX_CELL
    ) {
      throw new OrderWorkspaceInputError('사용자 정의 열 형식이 올바르지 않습니다.');
    }
    return { sourceKey: item.sourceKey, header: item.header, value: item.value };
  });
}

export function assertMutation(input: OrderMutationInput): void {
  assertCourierKind(input.kind);
  assertRequestId(input.requestId);
  if (!['append', 'patch', 'delete'].includes(input.operation)) {
    throw new OrderWorkspaceInputError('지원하지 않는 주문 변경입니다.');
  }
  if (!Array.isArray(input.rows) || input.rows.length < 1 || input.rows.length > 200) {
    throw new OrderWorkspaceInputError('주문 행 수가 허용 범위를 벗어났습니다.');
  }
  const seen = new Set<string>();
  for (const row of input.rows) {
    assertRowId(row.rowId);
    if (seen.has(row.rowId)) throw new OrderWorkspaceInputError('같은 주문 행이 요청에 반복되었습니다.');
    seen.add(row.rowId);
    if (input.operation !== 'delete') {
      assertStandardRow(row.standardRow);
      assertCustomColumns(row.customColumns);
    } else if (typeof row.expectedRevision !== 'number' || row.expectedRevision < 1) {
      throw new OrderWorkspaceInputError('삭제할 주문의 revision이 없습니다.');
    }
    if (input.operation === 'patch' && (typeof row.expectedRevision !== 'number' || row.expectedRevision < 1)) {
      throw new OrderWorkspaceInputError('수정할 주문의 revision이 없습니다.');
    }
  }
}

export function mutationMacBody(input: OrderMutationInput): unknown {
  return {
    kind: input.kind,
    operation: input.operation,
    requestId: input.requestId,
    issuedAt: input.issuedAt ?? null,
    workspaceGeneration: input.workspaceGeneration ?? null,
    rows: input.rows.map((row) => ({
      customColumns: row.customColumns ?? [],
      expectedRevision: row.expectedRevision ?? null,
      rowId: row.rowId,
      standardRow: row.standardRow ?? null,
    })),
  };
}

/** 동기화가 켜진 택배 화면에서는 미완성 공통 다운로드를 막는다. 매크로와 스위치 꺼짐은 기존 다운로드를 유지한다. */
export function courierSharedDownloadBlock(input: {
  syncClientEnabled: boolean;
  exportClientEnabled: boolean;
  macroVariant: boolean;
}): string | null {
  if (!input.syncClientEnabled || input.macroVariant || input.exportClientEnabled) return null;
  return '공통 주문 작업공간의 다운로드는 아직 연결되지 않았습니다. 포인트를 차감하지 않았고 주문은 그대로 둡니다.';
}

/**
 * 공통 동기화가 꺼진 뒤에도 서버에 연결된 주문을 로컬 다운로드로 바꾸지 않는다.
 * 연결되지 않은 기기 주문만 기존 로컬 다운로드를 유지한다.
 */
export function courierLinkedLocalDownloadBlock(input: {
  syncClientEnabled: boolean;
  exportClientEnabled: boolean;
  macroVariant: boolean;
  linkedRowIds: readonly string[];
  previewRowIds: readonly string[];
}): string | null {
  if (input.macroVariant) return null;
  if (input.syncClientEnabled && input.exportClientEnabled) return null;
  if (input.linkedRowIds.length === 0) return null;
  const linked = new Set(input.linkedRowIds);
  if (!input.previewRowIds.some((rowId) => linked.has(rowId))) return null;
  return '서버에 연결된 주문이 있어 이 기기만의 다운로드로 처리하지 않습니다. 공통 동기화가 켜진 뒤 히스토리에서 다시 받을 수 있습니다. 현재 미리보기는 유지됩니다.';
}
