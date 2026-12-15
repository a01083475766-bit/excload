/**
 * 미리보기 rowId ↔ Stage2 표준 행 스냅샷 (고정입력 변경 시 Fill Only 재적용용)
 */

export type OrderStandardRowsByRowId = Record<string, Record<string, string>>;

export function previewChunkLengthsMatch(
  rowIds: readonly string[],
  rows: readonly unknown[],
): boolean {
  return rowIds.length > 0 && rowIds.length === rows.length && rowIds.every((id) => Boolean(id));
}

export function registerOrderSnapshotsForPreviewChunk(
  snapshots: OrderStandardRowsByRowId,
  rowIds: readonly string[],
  standardRows: readonly Record<string, string>[],
): OrderStandardRowsByRowId {
  if (!previewChunkLengthsMatch(rowIds, standardRows)) return snapshots;
  const next = { ...snapshots };
  for (let i = 0; i < rowIds.length; i++) {
    const rowId = rowIds[i]!;
    const row = standardRows[i];
    if (!row) return snapshots;
    next[rowId] = { ...row };
  }
  return next;
}

export function registerCustomColumnsForPreviewChunk<T>(
  existing: Record<string, T[]>,
  rowIds: readonly string[],
  customColumns: readonly T[][],
): Record<string, T[]> {
  if (!previewChunkLengthsMatch(rowIds, customColumns)) return existing;
  const next = { ...existing };
  for (let i = 0; i < rowIds.length; i++) {
    next[rowIds[i]!] = [...(customColumns[i] ?? [])];
  }
  return next;
}

export function pruneOrderSnapshotsForRowIds(
  snapshots: OrderStandardRowsByRowId,
  rowIds: Iterable<string>,
): OrderStandardRowsByRowId {
  const next = { ...snapshots };
  for (const id of rowIds) {
    delete next[id];
  }
  return next;
}
