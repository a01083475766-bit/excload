import { canonicalJson } from '@/app/lib/workspace-settings/canonical';
import type { OrderCustomCell } from '@/app/lib/order-workspace/policy';
import type { OrderSyncOutboxItem } from '@/app/lib/order-workspace/persist';

export type PreviewSyncRow = { rowId: string };

export function factKey(row: Record<string, string> | undefined): string {
  return canonicalJson(row ?? {});
}

/** 미리보기 변경을 서버 대기열로 바꿉니다. 스냅샷이 없는 행은 출처가 불명확해 보내지 않습니다. */
export function planOrderOutboxChanges(input: {
  previewRows: readonly PreviewSyncRow[];
  snapshots: Record<string, Record<string, string>>;
  customColumns: Record<string, OrderCustomCell[]>;
  linked: readonly string[];
  serverIds: readonly string[];
  outbox: readonly OrderSyncOutboxItem[];
  revisions: Record<string, number>;
  hashes: Record<string, string>;
  editingRowId: string | null;
  generation: number;
  issuedAt: string;
  nextRequestId: () => string;
  /** local-only/conflict에서는 기존 로컬 행을 자동으로 올리지 않고, 초기화 이후 새로 생긴 행만 허용할 때 사용 */
  allowedNewIds?: ReadonlySet<string> | null;
}): OrderSyncOutboxItem[] {
  const previewIds = new Set(input.previewRows.map((row) => row.rowId));
  const queued = new Set(input.outbox.flatMap((item) => item.rows.map((row) => row.rowId)));
  const additions = input.previewRows.filter((row) => {
    if (!input.snapshots[row.rowId]) return false;
    if (input.linked.includes(row.rowId) || queued.has(row.rowId) || input.serverIds.includes(row.rowId)) {
      return false;
    }
    if (input.allowedNewIds && !input.allowedNewIds.has(row.rowId)) return false;
    return true;
  });
  const patches = input.linked.filter((rowId) => {
    if (!previewIds.has(rowId) || queued.has(rowId) || input.editingRowId === rowId) return false;
    return factKey(input.snapshots[rowId]) !== (input.hashes[rowId] ?? '');
  });
  const deletions = input.linked.filter((rowId) => !previewIds.has(rowId) && !queued.has(rowId));
  return [
    ...additions.map((row) => ({
      requestId: input.nextRequestId(),
      issuedAt: input.issuedAt,
      workspaceGeneration: input.generation,
      operation: 'append' as const,
      rows: [{
        rowId: row.rowId,
        standardRow: input.snapshots[row.rowId],
        customColumns: input.customColumns[row.rowId] ?? [],
      }],
    })),
    ...patches.map((rowId) => ({
      requestId: input.nextRequestId(),
      issuedAt: input.issuedAt,
      workspaceGeneration: input.generation,
      operation: 'patch' as const,
      rows: [{
        rowId,
        expectedRevision: input.revisions[rowId] ?? 1,
        standardRow: input.snapshots[rowId],
        customColumns: input.customColumns[rowId] ?? [],
      }],
    })),
    ...deletions.map((rowId) => ({
      requestId: input.nextRequestId(),
      issuedAt: input.issuedAt,
      workspaceGeneration: input.generation,
      operation: 'delete' as const,
      rows: [{ rowId, expectedRevision: input.revisions[rowId] ?? 1 }],
    })),
  ];
}

export function canAutoAdoptLocalOrders(input: {
  previewIds: readonly string[];
  snapshots: Record<string, Record<string, string>>;
}): boolean {
  return input.previewIds.length > 0 && input.previewIds.every((id) => Boolean(input.snapshots[id]));
}

/** 스냅샷이 없어 서버로 보내지 않은 미리보기 행 수 */
export function countUnsharedPreviewRows(input: {
  previewIds: readonly string[];
  snapshots: Record<string, Record<string, string>>;
}): number {
  return input.previewIds.filter((id) => !input.snapshots[id]).length;
}
