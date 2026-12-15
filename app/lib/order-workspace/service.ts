import { canonicalJson } from '@/app/lib/workspace-settings/canonical';
import {
  decryptOrderPayload,
  encryptOrderPayload,
  isOrderWorkspaceEncryptionConfigured,
  orderPayloadMac,
  orderRowAad,
} from '@/app/lib/order-workspace/crypto';
import {
  addDays,
  orderExportRetentionDays,
  orderWorkspaceLimits,
  orderWorkspacePurgeBatchSize,
  orderWorkspacePurgeDeadlineMs,
} from '@/app/lib/order-workspace/limits';
import {
  assertCourierKind,
  assertMutation,
  mutationMacBody,
  OrderWorkspaceInputError,
  type OrderCustomCell,
  type OrderMutationInput,
} from '@/app/lib/order-workspace/policy';
import type {
  OrderWorkspacePurgeResult,
  OrderWorkspaceStore,
  StoredOrderRow,
} from '@/app/lib/order-workspace/store';

export class OrderWorkspaceConflictError extends Error {
  constructor(message = '주문 작업공간이 다른 변경과 충돌했습니다.') {
    super(message);
    this.name = 'OrderWorkspaceConflictError';
  }
}

export class OrderWorkspaceLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrderWorkspaceLimitError';
  }
}

export class OrderWorkspaceKeyError extends Error {
  constructor() {
    super('주문정보 암호화 키를 사용할 수 없습니다.');
    this.name = 'OrderWorkspaceKeyError';
  }
}

export class OrderWorkspaceStaleError extends Error {
  constructor() {
    super('오래된 주문 요청입니다.');
    this.name = 'OrderWorkspaceStaleError';
  }
}

export type PublicOrderRow = {
  rowId: string;
  revision: number;
  deleted: boolean;
  standardRow: Record<string, string> | null;
  customColumns: OrderCustomCell[];
};

export type MutationResult = {
  cursor: number;
  rows: { rowId: string; revision: number; deleted: boolean }[];
  replayed: boolean;
};

function requireKey(): void {
  if (!isOrderWorkspaceEncryptionConfigured()) throw new OrderWorkspaceKeyError();
}

function encryptRow(
  userId: string,
  workspaceId: string,
  rowId: string,
  standardRow: Record<string, string>,
  customColumns: OrderCustomCell[],
) {
  const row = encryptOrderPayload(
    canonicalJson(standardRow),
    orderRowAad(userId, workspaceId, rowId, 'row'),
  );
  const custom = encryptOrderPayload(
    canonicalJson(customColumns),
    orderRowAad(userId, workspaceId, rowId, 'custom'),
  );
  return { row, custom };
}

function decryptStored(
  userId: string,
  workspaceId: string,
  row: StoredOrderRow,
): PublicOrderRow | null {
  if (row.deletedAt || !row.rowCiphertext || !row.rowIv || !row.rowAuthTag) {
    return {
      rowId: row.rowId,
      revision: row.revision,
      deleted: Boolean(row.deletedAt),
      standardRow: null,
      customColumns: [],
    };
  }
  try {
    const standardRow = JSON.parse(
      decryptOrderPayload(
        { ciphertext: row.rowCiphertext, iv: row.rowIv, authTag: row.rowAuthTag },
        orderRowAad(userId, workspaceId, row.rowId, 'row'),
      ),
    ) as Record<string, string>;
    let customColumns: OrderCustomCell[] = [];
    if (row.customCiphertext && row.customIv && row.customAuthTag) {
      customColumns = JSON.parse(
        decryptOrderPayload(
          { ciphertext: row.customCiphertext, iv: row.customIv, authTag: row.customAuthTag },
          orderRowAad(userId, workspaceId, row.rowId, 'custom'),
        ),
      ) as OrderCustomCell[];
    }
    return {
      rowId: row.rowId,
      revision: row.revision,
      deleted: false,
      standardRow,
      customColumns,
    };
  } catch {
    return null;
  }
}

function payloadBytes(row: {
  rowCiphertext: string | null;
  customCiphertext: string | null;
}): number {
  return (row.rowCiphertext?.length ?? 0) + (row.customCiphertext?.length ?? 0);
}

export async function mutateOrderWorkspace(
  store: OrderWorkspaceStore,
  userId: string,
  input: OrderMutationInput,
  now = new Date(),
): Promise<MutationResult> {
  requireKey();
  assertMutation(input);
  const mac = orderPayloadMac(mutationMacBody(input));
  const limits = orderWorkspaceLimits();
  const expiresAt = addDays(now, limits.retentionDays);

  return store.transaction(async (tx) => {
    const existingRequest = await tx.findRequest(userId, input.requestId);
    if (existingRequest) {
      if (existingRequest.payloadHash !== mac) throw new OrderWorkspaceConflictError();
      const stored = JSON.parse(existingRequest.resultJson) as MutationResult;
      return { ...stored, replayed: true };
    }
    if (input.issuedAt) {
      const issued = new Date(input.issuedAt);
      const maxAge = limits.retentionDays * 24 * 60 * 60 * 1000;
      if (Number.isNaN(issued.getTime()) || now.getTime() - issued.getTime() > maxAge) {
        throw new OrderWorkspaceStaleError();
      }
    }

    const workspace = await tx.lockWorkspace(userId, input.kind);
    if (
      typeof input.workspaceGeneration === 'number' &&
      input.workspaceGeneration < workspace.generation
    ) {
      throw new OrderWorkspaceStaleError();
    }
    const found = await tx.findRows(
      workspace.id,
      input.rows.map((row) => row.rowId),
    );
    const byId = new Map(found.map((row) => [row.rowId, row]));

    if (input.operation === 'append') {
      const active = await tx.countActive(workspace.id);
      if (active + input.rows.length > limits.maxRows) {
        throw new OrderWorkspaceLimitError('계정별 주문 행 수 한도를 초과했습니다.');
      }
      let bytes = await tx.sumBytes(workspace.id);
      const disposed = await tx.findDispositions(input.rows.map((row) => row.rowId));
      if (disposed.length > 0) throw new OrderWorkspaceConflictError();
      const prepared = input.rows.map((row) => {
        if (byId.has(row.rowId)) throw new OrderWorkspaceConflictError();
        const encrypted = encryptRow(
          userId,
          workspace.id,
          row.rowId,
          row.standardRow ?? {},
          row.customColumns ?? [],
        );
        bytes += payloadBytes({
          rowCiphertext: encrypted.row.ciphertext,
          customCiphertext: encrypted.custom.ciphertext,
        });
        return { row, encrypted };
      });
      if (bytes > limits.maxBytes) {
        throw new OrderWorkspaceLimitError('계정별 주문 저장 용량 한도를 초과했습니다.');
      }
      const cursor = await tx.bumpCursor(workspace.id);
      for (const item of prepared) {
        await tx.insertRow({
          userId,
          workspaceId: workspace.id,
          rowId: item.row.rowId,
          revision: 1,
          changeCursor: cursor,
          deletedAt: null,
          expiresAt,
          batchRequestId: input.requestId,
          rowCiphertext: item.encrypted.row.ciphertext,
          rowIv: item.encrypted.row.iv,
          rowAuthTag: item.encrypted.row.authTag,
          customCiphertext: item.encrypted.custom.ciphertext,
          customIv: item.encrypted.custom.iv,
          customAuthTag: item.encrypted.custom.authTag,
          encryptionKeyVersion: item.encrypted.row.keyVersion,
        });
      }
      const result: MutationResult = {
        cursor,
        replayed: false,
        rows: prepared.map((item) => ({ rowId: item.row.rowId, revision: 1, deleted: false })),
      };
      await tx.saveRequest({
        userId,
        workspaceId: workspace.id,
        requestId: input.requestId,
        payloadHash: mac,
        resultJson: JSON.stringify(result),
      });
      return result;
    }

    const cursor = await tx.bumpCursor(workspace.id);
    const results: MutationResult['rows'] = [];
    for (const row of input.rows) {
      const current = byId.get(row.rowId);
      if (!current) throw new OrderWorkspaceConflictError();
      if (current.deletedAt) {
        results.push({ rowId: row.rowId, revision: current.revision, deleted: true });
        continue;
      }
      if (current.revision !== row.expectedRevision) throw new OrderWorkspaceConflictError();
      if (input.operation === 'delete') {
        const updated = await tx.updateRow(workspace.id, row.rowId, current.revision, {
          revision: current.revision + 1,
          changeCursor: cursor,
          deletedAt: now,
          expiresAt,
          batchRequestId: input.requestId,
          rowCiphertext: null,
          rowIv: null,
          rowAuthTag: null,
          customCiphertext: null,
          customIv: null,
          customAuthTag: null,
          encryptionKeyVersion: current.encryptionKeyVersion,
        });
        if (!updated) throw new OrderWorkspaceConflictError();
        await tx.saveDisposition({
          rowId: row.rowId,
          userId,
          workspaceId: workspace.id,
          reason: 'deleted',
        });
        results.push({ rowId: row.rowId, revision: current.revision + 1, deleted: true });
        continue;
      }
      const encrypted = encryptRow(
        userId,
        workspace.id,
        row.rowId,
        row.standardRow ?? {},
        row.customColumns ?? [],
      );
      // 작업 중 주문은 최초 서버 저장 시 잡은 expiresAt을 유지한다(수정으로 연장하지 않음).
      const updated = await tx.updateRow(workspace.id, row.rowId, current.revision, {
        revision: current.revision + 1,
        changeCursor: cursor,
        deletedAt: null,
        expiresAt: current.expiresAt,
        batchRequestId: input.requestId,
        rowCiphertext: encrypted.row.ciphertext,
        rowIv: encrypted.row.iv,
        rowAuthTag: encrypted.row.authTag,
        customCiphertext: encrypted.custom.ciphertext,
        customIv: encrypted.custom.iv,
        customAuthTag: encrypted.custom.authTag,
        encryptionKeyVersion: encrypted.row.keyVersion,
      });
      if (!updated) throw new OrderWorkspaceConflictError();
      results.push({ rowId: row.rowId, revision: current.revision + 1, deleted: false });
    }
    const result: MutationResult = { cursor, replayed: false, rows: results };
    await tx.saveRequest({
      userId,
      workspaceId: workspace.id,
      requestId: input.requestId,
      payloadHash: mac,
      resultJson: JSON.stringify(result),
    });
    return result;
  });
}

export type OrderDecryptStatus = 'empty' | 'ok' | 'partial' | 'failed';

function acknowledgedRowIdsFromResults(results: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const resultJson of results) {
    try {
      const parsed = JSON.parse(resultJson) as { rows?: { rowId?: string }[] };
      for (const row of parsed.rows ?? []) {
        if (typeof row.rowId === 'string' && row.rowId.length > 0) ids.add(row.rowId);
      }
    } catch {
      // 결과 형식이 아니면 주문 번호로 쓰지 않는다.
    }
  }
  return [...ids];
}

export async function listOrderWorkspace(
  store: OrderWorkspaceStore,
  userId: string,
  kind: string,
  since: number | null,
): Promise<{
  cursor: number;
  generation: number;
  retainedCursor: number;
  mode: 'full' | 'refresh' | 'changes';
  rows: PublicOrderRow[];
  undecryptable: number;
  decryptStatus: OrderDecryptStatus;
  acknowledgedRowIds: string[];
}> {
  requireKey();
  try {
    assertCourierKind(kind);
  } catch (error) {
    if (error instanceof OrderWorkspaceInputError) throw error;
    throw error;
  }
  return store.transaction(async (tx) => {
    const workspace = await tx.lockWorkspace(userId, kind);
    const cursor = await tx.readCursor(workspace.id);
    const stale = since != null && since < workspace.retainedCursor;
    const full = since == null;
    const stored = await tx.listChanges(workspace.id, full || stale ? null : since);
    const rows: PublicOrderRow[] = [];
    let undecryptable = 0;
    let readable = 0;
    let unreadable = 0;
    for (const row of stored) {
      const hadCiphertext = Boolean(row.rowCiphertext && row.rowIv && row.rowAuthTag);
      const decoded = decryptStored(userId, workspace.id, row);
      if (!decoded) {
        undecryptable += 1;
        if (hadCiphertext) unreadable += 1;
        continue;
      }
      if (hadCiphertext && decoded.standardRow) readable += 1;
      if (full && decoded.deleted) continue;
      rows.push(decoded);
    }
    const decryptStatus: OrderDecryptStatus = unreadable === 0
      ? (readable === 0 ? 'empty' : 'ok')
      : (readable === 0 ? 'failed' : 'partial');
    const acknowledged = new Set<string>(acknowledgedRowIdsFromResults(await tx.listRequestResults(workspace.id)));
    for (const row of rows) acknowledged.add(row.rowId);
    for (const item of await tx.listDispositions(workspace.id)) acknowledged.add(item.rowId);
    if (full || stale) {
      const seen = new Set(rows.map((row) => row.rowId));
      for (const item of await tx.listDispositions(workspace.id)) {
        if (seen.has(item.rowId)) continue;
        rows.push({
          rowId: item.rowId,
          revision: 0,
          deleted: true,
          standardRow: null,
          customColumns: [],
        });
      }
    }
    return {
      cursor,
      generation: workspace.generation,
      retainedCursor: workspace.retainedCursor,
      mode: full ? 'full' : stale ? 'refresh' : 'changes',
      rows,
      undecryptable,
      decryptStatus,
      acknowledgedRowIds: [...acknowledged],
    };
  });
}

export async function purgeExpiredOrderRows(
  store: OrderWorkspaceStore,
  now = new Date(),
  options?: { batchSize?: number; deadlineMs?: number },
): Promise<OrderWorkspacePurgeResult> {
  const limits = orderWorkspaceLimits();
  const until = addDays(now, limits.retentionDays);
  return store.purgeExpired(now, until, {
    batchSize: options?.batchSize ?? orderWorkspacePurgeBatchSize(),
    requestRetentionDays: Math.max(limits.retentionDays, orderExportRetentionDays()),
    deadlineMs: options?.deadlineMs ?? orderWorkspacePurgeDeadlineMs(),
  });
}
