import type { OrderCustomCell } from '@/app/lib/order-workspace/policy';

export type OrderSyncOutboxItem = {
  requestId: string;
  issuedAt?: string;
  workspaceGeneration?: number;
  /** 처리 여부를 서버에서 확인하지 못해 자동으로 다시 보내지 않는 항목 */
  hold?: boolean;
  operation: 'append' | 'patch' | 'delete';
  rows: {
    rowId: string;
    expectedRevision?: number;
    standardRow?: Record<string, string>;
    customColumns?: OrderCustomCell[];
  }[];
};

export type OrderSyncPersist = {
  linkedRowIds: string[];
  revisions: Record<string, number>;
  outbox: OrderSyncOutboxItem[];
  initialized: boolean;
};

export type SyncPhase =
  | 'checking'
  | 'saving'
  | 'ready'
  | 'local-only'
  | 'conflict'
  | 'offline'
  | 'need-template'
  | 'error';

export function decideInitialLink(input: {
  localIds: readonly string[];
  serverIds: readonly string[];
  hasTemplate: boolean;
}): 'ready' | 'local-only' | 'apply-server' | 'conflict' | 'need-template' {
  const local = new Set(input.localIds);
  const server = new Set(input.serverIds);
  if (server.size === 0 && local.size === 0) return 'ready';
  if (server.size === 0) return 'local-only';
  if (local.size === 0) return input.hasTemplate ? 'apply-server' : 'need-template';
  if ([...local].every((id) => server.has(id))) {
    return input.hasTemplate ? 'ready' : 'need-template';
  }
  return 'conflict';
}

export function emptyOrderSyncPersist(): OrderSyncPersist {
  return { linkedRowIds: [], revisions: {}, outbox: [], initialized: false };
}

export type StaleRecoveryPlan = {
  outbox: OrderSyncOutboxItem[];
  dropPreviewIds: string[];
  uncertain: boolean;
  message: string;
};

/**
 * stale로 거절된 대기열을 서버에 확인된 상태와 비교한다.
 * 이미 완료·삭제된 주문만 빼고, 서버에 없는 신규 주문은 새 요청으로 남긴다.
 * 완료 여부를 알 수 없는 수정·삭제는 자동으로 다시 보내거나 지우지 않는다.
 */
export function planStaleRecovery(input: {
  outbox: readonly OrderSyncOutboxItem[];
  serverActiveIds: readonly string[];
  serverDeletedIds: readonly string[];
  /** 서버가 요청 기록과 처리 기록까지 확인했을 때만 true */
  serverChecked: boolean;
  /** 한 번이라도 저장·완료·삭제 기록이 있는 주문 번호 */
  acknowledgedRowIds?: readonly string[];
  generation: number;
  now?: string;
  nextRequestId?: () => string;
}): StaleRecoveryPlan {
  const active = new Set(input.serverActiveIds);
  const deleted = new Set(input.serverDeletedIds);
  const acknowledged = new Set(input.acknowledgedRowIds ?? []);
  const drop = new Set<string>();
  let uncertain = false;
  const outbox: OrderSyncOutboxItem[] = [];
  const now = input.now ?? new Date().toISOString();
  let sequence = 0;
  const nextId = () => input.nextRequestId?.() ?? `retry-${now}-${sequence++}`;
  for (const item of input.outbox) {
    if (item.hold) {
      uncertain = true;
      outbox.push({ ...item, rows: item.rows.map((row) => ({ ...row })) });
      continue;
    }
    if (item.operation === 'append') {
      const unsent = item.rows.filter((row) => {
        if (deleted.has(row.rowId)) {
          drop.add(row.rowId);
          return false;
        }
        if (active.has(row.rowId)) return false;
        const seenBefore = acknowledged.has(row.rowId);
        if (!input.serverChecked || seenBefore) {
          uncertain = true;
          return false;
        }
        return true;
      });
      const unresolved = item.rows.filter((row) => (
        !deleted.has(row.rowId)
        && !active.has(row.rowId)
        && (!input.serverChecked || acknowledged.has(row.rowId))
      ));
      if (unresolved.length > 0) {
        uncertain = true;
        outbox.push({
          ...item,
          hold: true,
          rows: unresolved.map((row) => ({ ...row, customColumns: row.customColumns ? [...row.customColumns] : undefined })),
        });
      }
      if (unsent.length === 0) continue;
      outbox.push({
        requestId: nextId(),
        issuedAt: now,
        workspaceGeneration: input.generation,
        operation: 'append',
        rows: unsent.map((row) => ({ ...row, customColumns: row.customColumns ? [...row.customColumns] : undefined })),
      });
      continue;
    }
    const done = item.rows.length > 0 && item.rows.every((row) => deleted.has(row.rowId));
    if (done) {
      for (const row of item.rows) drop.add(row.rowId);
      continue;
    }
    const unknown = item.rows.some((row) => !deleted.has(row.rowId) && !active.has(row.rowId));
    if (unknown) {
      uncertain = true;
      outbox.push({
        ...item,
        hold: true,
        rows: item.rows.map((row) => ({ ...row, customColumns: row.customColumns ? [...row.customColumns] : undefined })),
      });
      continue;
    }
    outbox.push({
      ...item,
      requestId: nextId(),
      issuedAt: now,
      workspaceGeneration: input.generation,
      hold: false,
      rows: item.rows.map((row) => ({ ...row, customColumns: row.customColumns ? [...row.customColumns] : undefined })),
    });
  }
  return {
    outbox,
    dropPreviewIds: [...drop],
    uncertain,
    message: uncertain
      ? '처리 여부를 확인하지 못한 변경이 있습니다. 자동으로 다시 등록하거나 지우지 않았습니다. 내용을 확인한 뒤 복구하세요.'
      : '이미 처리된 주문은 정리했고, 아직 서버에 없는 신규 주문은 유지합니다.',
  };
}
