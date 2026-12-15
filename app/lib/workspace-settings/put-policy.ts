/**
 * 재전송된 이전 요청이 더 새로운 저장을 덮지 못하게 한다.
 * 같은 requestId와 같은 본문만 마지막 성공으로 다시 돌려준다.
 * 같은 requestId에 다른 본문이 오면 저장하지 않고 거절한다.
 * lastRequestId는 마지막 성공 요청 하나만 기억한다.
 */

export type SettingRowSnapshot = {
  revision: number;
  lastRequestId: string | null;
  deletedAt: string | null;
  payloadHash: string | null;
};

export type PutDecision =
  | { type: 'replay' }
  | { type: 'unchanged' }
  | { type: 'apply'; nextRevision: number; restore: boolean }
  | { type: 'reject-stale' }
  | { type: 'reject-replay-mismatch' };

export function evaluateWorkspacePut(
  row: SettingRowSnapshot | null,
  input: { revision: number; requestId: string; payloadHash: string },
): PutDecision {
  if (row && row.lastRequestId && row.lastRequestId === input.requestId) {
    if (row.payloadHash && row.payloadHash === input.payloadHash) return { type: 'replay' };
    return { type: 'reject-replay-mismatch' };
  }
  if (!row) {
    if (input.revision !== 0) return { type: 'reject-stale' };
    return { type: 'apply', nextRevision: 1, restore: false };
  }
  if (row.revision !== input.revision) return { type: 'reject-stale' };
  if (!row.deletedAt && row.payloadHash && row.payloadHash === input.payloadHash) {
    return { type: 'unchanged' };
  }
  return {
    type: 'apply',
    nextRevision: row.revision + 1,
    restore: Boolean(row.deletedAt),
  };
}

export type DeleteDecision =
  | { type: 'replay' }
  | { type: 'apply'; nextRevision: number }
  | { type: 'reject-stale' }
  | { type: 'missing' };

export function evaluateWorkspaceDelete(
  row: SettingRowSnapshot | null,
  input: { revision: number; requestId: string },
): DeleteDecision {
  if (!row) return { type: 'missing' };
  if (row.lastRequestId && row.lastRequestId === input.requestId) return { type: 'replay' };
  if (row.revision !== input.revision) return { type: 'reject-stale' };
  if (row.deletedAt) return { type: 'replay' };
  return { type: 'apply', nextRevision: row.revision + 1 };
}
