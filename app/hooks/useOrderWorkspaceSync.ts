'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { reconvertStandardPreview } from '@/app/lib/order-reconvert';
import type { TemplateBridgeFile } from '@/app/pipeline/template/types';
import type { CustomColumnCell } from '@/app/pipeline/order/order-pipeline';
import { decideInitialLink, planStaleRecovery, type OrderSyncPersist, type SyncPhase } from '@/app/lib/order-workspace/persist';
import { fetchOrderWorkspace, postOrderMutation, type RemoteOrderRow } from '@/app/lib/order-workspace/sync-client';
import {
  canAutoAdoptLocalOrders,
  countUnsharedPreviewRows,
  factKey,
  planOrderOutboxChanges,
} from '@/app/lib/order-workspace/outbox-plan';
import { templateUsesDirectHeaderMappings } from '@/app/lib/order-workspace/direct-share';
import { buildDirectPreviewRowsFromStandardRows } from '@/app/lib/user-custom-format-direct-base-mapping';

type PreviewRow = { rowId: string; data: Record<string, string> };

const POLL_MS = 12_000;
const RETRY_MS = 12_000;

function requestId(): string {
  return `ord-${crypto.randomUUID()}`;
}

export function useOrderWorkspaceSync(args: {
  active: boolean;
  userId: string | null;
  restored: OrderSyncPersist | null;
  template: TemplateBridgeFile | null;
  fixedInput: Record<string, string>;
  previewRows: PreviewRow[];
  snapshots: Record<string, Record<string, string>>;
  customColumns: Record<string, CustomColumnCell[]>;
  editingRowId: string | null;
  setPreviewRows: (rows: PreviewRow[]) => void;
  setSnapshots: (rows: Record<string, Record<string, string>>) => void;
  setCustomColumns: (rows: Record<string, CustomColumnCell[]>) => void;
  setCourierHeaders: (headers: string[]) => void;
  onPersist: (value: OrderSyncPersist) => void;
}): {
  phase: SyncPhase;
  detail: string | null;
  countLabel: string;
  syncNow: () => void;
  adoptLocal: () => void;
  useServer: () => void;
  revisions: Record<string, number>;
  linkedIds: string[];
  pendingChanges: number;
  unsharedCount: number;
  markExported: (ids: string[]) => void;
} {
  const argsRef = useRef(args);
  argsRef.current = args;
  const epochRef = useRef(0);
  const seenUserRef = useRef<string | null>(null);
  const applyingRef = useRef(false);
  const flushingRef = useRef(false);
  const hashesRef = useRef<Record<string, string>>({});
  const initializedRef = useRef(false);
  const [phase, setPhase] = useState<SyncPhase>('checking');
  const [detail, setDetail] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [linked, setLinked] = useState<string[]>([]);
  const [revisions, setRevisions] = useState<Record<string, number>>({});
  const [outbox, setOutbox] = useState<OrderSyncPersist['outbox']>([]);
  const outboxRef = useRef(outbox);
  outboxRef.current = outbox;
  const [initialized, setInitialized] = useState(false);
  const [serverIds, setServerIds] = useState<string[]>([]);
  const [generation, setGeneration] = useState(1);
  const [flushNonce, setFlushNonce] = useState(0);
  const initialLocalIdsRef = useRef<string[]>([]);

  const persist = useCallback(() => {
    argsRef.current.onPersist({
      linkedRowIds: linked,
      revisions,
      outbox,
      initialized,
    });
  }, [initialized, linked, outbox, revisions]);

  useEffect(() => {
    if (!args.active) return;
    persist();
  }, [args.active, persist]);

  const applyRemote = useCallback(async (rows: RemoteOrderRow[], full: boolean) => {
    const current = argsRef.current;
    const activeRows = rows.filter((row) => !row.deleted && row.standardRow);
    if (!current.template) {
      setPhase('need-template');
      setDetail('공통 주문을 표시하려면 이 기기에서 택배 양식을 선택하세요. 주문정보는 서버에 그대로 둡니다.');
      return;
    }
    const rebuilt = activeRows.length
      ? templateUsesDirectHeaderMappings(current.template)
        ? {
            ok: true as const,
            previewRows: buildDirectPreviewRowsFromStandardRows(
              activeRows.map((row) => row.standardRow!),
              current.template,
              current.fixedInput,
            ),
            unusedCustomHeaders: [] as string[],
            ambiguousCustomHeaders: [] as string[],
          }
        : await reconvertStandardPreview({
            template: current.template,
            rowIds: activeRows.map((row) => row.rowId),
            snapshots: Object.fromEntries(activeRows.map((row) => [row.rowId, row.standardRow!])),
            customColumnsByRowId: Object.fromEntries(activeRows.map((row) => [row.rowId, row.customColumns])),
            fixedInput: current.fixedInput,
          })
      : { ok: true as const, previewRows: [], unusedCustomHeaders: [], ambiguousCustomHeaders: [] };
    if (!rebuilt.ok) {
      setPhase('error');
      setDetail('공통 주문을 이 기기의 양식으로 만들지 못했습니다. 기존 미리보기는 유지됩니다.');
      return;
    }
    const previewById = Object.fromEntries(
      activeRows.map((row, index) => [row.rowId, rebuilt.previewRows[index] ?? {}]),
    );
    applyingRef.current = true;
    const editing = current.editingRowId;
    let nextPreview = full ? [] : [...current.previewRows];
    if (full) {
      const ordered = [...activeRows].reverse();
      nextPreview = ordered.map((row) => ({ rowId: row.rowId, data: previewById[row.rowId] ?? {} }));
    } else {
      nextPreview = nextPreview.filter((row) => {
        const remote = rows.find((item) => item.rowId === row.rowId);
        if (remote?.deleted && row.rowId !== editing) return false;
        if (remote?.deleted && row.rowId === editing) {
          setDetail('다른 기기에서 처리된 주문을 편집 중입니다. 편집을 마치면 작업 목록에서 빠집니다.');
        }
        return true;
      });
      for (const row of activeRows) {
        if (row.rowId === editing) continue;
        const preview = { rowId: row.rowId, data: previewById[row.rowId] ?? {} };
        const index = nextPreview.findIndex((item) => item.rowId === row.rowId);
        if (index >= 0) nextPreview[index] = preview;
        else nextPreview = [preview, ...nextPreview];
      }
    }
    const nextSnapshots = { ...(full ? {} : current.snapshots) };
    const nextCustom = { ...(full ? {} : current.customColumns) };
    for (const row of rows) {
      if (row.rowId === editing) {
        if (current.snapshots[row.rowId]) nextSnapshots[row.rowId] = current.snapshots[row.rowId];
        if (current.customColumns[row.rowId]) nextCustom[row.rowId] = current.customColumns[row.rowId];
        continue;
      }
      if (row.deleted) {
        if (row.rowId !== editing) {
          delete nextSnapshots[row.rowId];
          delete nextCustom[row.rowId];
        }
        continue;
      }
      if (row.standardRow) nextSnapshots[row.rowId] = row.standardRow;
      nextCustom[row.rowId] = row.customColumns;
      hashesRef.current[row.rowId] = factKey(row.standardRow ?? undefined);
    }
    current.setPreviewRows(nextPreview);
    current.setSnapshots(nextSnapshots);
    current.setCustomColumns(nextCustom);
    if (current.template.courierHeaders.length > 0) {
      current.setCourierHeaders(current.template.courierHeaders);
    }
    setLinked((prev) => {
      const next = new Set(full ? [] : prev);
      for (const row of rows) {
        if (row.deleted) next.delete(row.rowId);
        else if (row.standardRow) next.add(row.rowId);
      }
      return [...next];
    });
    setRevisions((prev) => {
      const next = { ...prev };
      for (const row of rows) next[row.rowId] = row.revision;
      return next;
    });
    setServerIds((prev) => {
      const next = new Set(full ? [] : prev);
      for (const row of rows) {
        if (row.deleted) next.delete(row.rowId);
        else if (row.standardRow) next.add(row.rowId);
      }
      return [...next];
    });
    const notes: string[] = [];
    if (rebuilt.ok && rebuilt.ambiguousCustomHeaders.length > 0) {
      notes.push(`같은 이름의 사용자 열은 넣지 않았습니다: ${rebuilt.ambiguousCustomHeaders.join(', ')}`);
    }
    if (rebuilt.ok && rebuilt.unusedCustomHeaders.length > 0) {
      notes.push(`이 양식에 없는 사용자 열은 작업 데이터에 남겨 두었습니다: ${rebuilt.unusedCustomHeaders.join(', ')}`);
    }
    setDetail(notes.length > 0 ? notes.join(' ') : null);
    setPhase('ready');
  }, []);

  const pull = useCallback(async (full: boolean) => {
    const epoch = epochRef.current;
    const userId = argsRef.current.userId;
    setPhase((prev) => (prev === 'saving' ? prev : 'checking'));
    const listed = await fetchOrderWorkspace(full ? null : cursor);
    if (epoch !== epochRef.current || userId !== argsRef.current.userId) return;
    if (!listed.ok) {
      setPhase(listed.status === 404 ? 'error' : 'offline');
      setDetail(
        listed.status === 404
          ? '주문 동기화 서버가 꺼져 있습니다. 이 기기의 주문은 유지됩니다.'
          : '서버에 저장하지 못한 주문이 있습니다. 연결이 돌아오면 다시 보냅니다.',
      );
      return;
    }
    if (typeof listed.body.generation === 'number') setGeneration(listed.body.generation);
    const decryptStatus = listed.body.decryptStatus
      ?? (listed.body.undecryptable > 0 ? 'failed' : (listed.body.rows.some((row) => !row.deleted && row.standardRow) ? 'ok' : 'empty'));
    if (decryptStatus === 'failed' || decryptStatus === 'partial') {
      setDetail(
        decryptStatus === 'partial'
          ? '일부 주문을 읽지 못했습니다. 읽은 주문만 표시하고, 읽지 못한 주문은 서버에 그대로 둡니다. 공통 다운로드는 멈춥니다.'
          : '서버의 주문을 읽지 못했습니다. 주문이 없는 것으로 처리하지 않았고 서버 데이터는 지우지 않았습니다.',
      );
      if (decryptStatus === 'partial') {
        const readable = listed.body.rows.filter((row) => row.deleted || row.standardRow);
        if (readable.length > 0) await applyRemote(readable, false);
      }
      setPhase('error');
      return;
    }
    setCursor(listed.body.cursor);
    const current = argsRef.current;
    const serverActive = listed.body.rows.filter((row) => !row.deleted).map((row) => row.rowId);
    if (listed.body.mode === 'refresh') {
      if (listed.body.rows.length > 0) await applyRemote(listed.body.rows, false);
      setPhase(outbox.length > 0 ? 'saving' : 'ready');
      return;
    }
    if (!initializedRef.current || full || listed.body.mode === 'full') {
      const decision = decideInitialLink({
        localIds: current.previewRows.map((row) => row.rowId),
        serverIds: serverActive,
        hasTemplate: Boolean(current.template),
      });
      setInitialized(true);
      initializedRef.current = true;
      setServerIds(serverActive);
      if (decision === 'local-only') {
        initialLocalIdsRef.current = current.previewRows.map((row) => row.rowId);
        if (canAutoAdoptLocalOrders({
          previewIds: current.previewRows.map((row) => row.rowId),
          snapshots: current.snapshots,
        })) {
          setPhase('saving');
          setDetail(null);
          setOutbox((prev) => [
            ...prev,
            {
              requestId: requestId(),
              issuedAt: new Date().toISOString(),
              workspaceGeneration: generation,
              operation: 'append',
              rows: current.previewRows.map((row) => ({
                rowId: row.rowId,
                standardRow: current.snapshots[row.rowId],
                customColumns: current.customColumns[row.rowId] ?? [],
              })),
            },
          ]);
          return;
        }
        setPhase('local-only');
        setDetail('이 기기에만 저장된 주문이 있습니다. 공통 작업공간에 추가하려면 아래 버튼을 누르세요.');
        return;
      }
      if (decision === 'conflict') {
        setPhase('conflict');
        setDetail('이 기기와 공통 작업공간의 주문이 다릅니다. 어느 쪽을 사용할지 선택하세요.');
        return;
      }
      if (decision === 'need-template') {
        setPhase('need-template');
        setDetail('공통 주문을 표시하려면 이 기기에서 택배 양식을 선택하세요. 주문정보는 서버에 그대로 둡니다.');
        return;
      }
      if (decision === 'apply-server' || serverActive.length > 0) {
        await applyRemote(listed.body.rows, true);
        return;
      }
      setPhase('ready');
      setDetail(null);
      return;
    }
    if (listed.body.rows.length > 0) await applyRemote(listed.body.rows, false);
    else setPhase(outbox.length > 0 ? 'saving' : 'ready');
  }, [applyRemote, cursor, generation, outbox.length]);

  useEffect(() => {
    if (!args.active || args.restored == null) return;
    const userKey = args.userId ?? 'guest';
    if (seenUserRef.current === userKey) return;
    seenUserRef.current = userKey;
    const epoch = epochRef.current + 1;
    epochRef.current = epoch;
    setLinked(args.restored.linkedRowIds);
    setRevisions(args.restored.revisions);
    setOutbox(args.restored.outbox);
    setInitialized(args.restored.initialized);
    initializedRef.current = args.restored.initialized;
    for (const [rowId, row] of Object.entries(argsRef.current.snapshots)) {
      hashesRef.current[rowId] = factKey(row);
    }
    void pull(!args.restored.initialized);
  }, [args.active, args.restored, args.userId, pull]);

  useEffect(() => {
    if (!args.active || !initialized || phase === 'conflict' || phase === 'need-template') {
      return;
    }
    if (applyingRef.current) {
      applyingRef.current = false;
      for (const [rowId, row] of Object.entries(args.snapshots)) hashesRef.current[rowId] = factKey(row);
    }
    const initialLocal = new Set(initialLocalIdsRef.current);
    const allowedNewIds = phase === 'local-only'
      ? new Set(args.previewRows.map((row) => row.rowId).filter((id) => !initialLocal.has(id)))
      : null;
    const planned = planOrderOutboxChanges({
      previewRows: args.previewRows,
      snapshots: args.snapshots,
      customColumns: args.customColumns,
      linked,
      serverIds,
      outbox,
      revisions,
      hashes: hashesRef.current,
      editingRowId: args.editingRowId,
      generation,
      issuedAt: new Date().toISOString(),
      nextRequestId: requestId,
      allowedNewIds,
    });
    if (planned.length === 0) return;
    setOutbox((prev) => [...prev, ...planned]);
    for (const item of planned) {
      for (const row of item.rows) {
        if (row.standardRow) hashesRef.current[row.rowId] = factKey(row.standardRow);
      }
    }
  }, [
    args.active,
    args.customColumns,
    args.editingRowId,
    args.previewRows,
    args.snapshots,
    initialized,
    linked,
    outbox,
    phase,
    generation,
    revisions,
    serverIds,
  ]);

  useEffect(() => {
    if (!args.active || outbox.length === 0 || flushingRef.current) return;
    const item = outbox.find((entry) => !entry.hold);
    if (!item) return;
    flushingRef.current = true;
    const epoch = epochRef.current;
    const userId = args.userId;
    setPhase('saving');
    void postOrderMutation({
      kind: 'courier',
      requestId: item.requestId,
      operation: item.operation,
      rows: item.rows,
      issuedAt: item.issuedAt,
      workspaceGeneration: item.workspaceGeneration,
    }).then(async (result) => {
      flushingRef.current = false;
      if (epoch !== epochRef.current || userId !== argsRef.current.userId) return;
      if (!result.ok) {
        if (result.status === 409 && result.error === 'stale') {
          const listed = await fetchOrderWorkspace(null);
          if (epoch !== epochRef.current || userId !== argsRef.current.userId) return;
          if (!listed.ok) {
            setOutbox((prev) => prev.map((entry) => (
              entry.requestId === item.requestId ? { ...entry, hold: true } : entry
            )));
            setPhase('conflict');
            setDetail('저장 여부를 확인하지 못했습니다. 아직 보내지 않은 주문은 지우지 않았습니다. 연결을 확인한 뒤 복구하세요.');
            return;
          }
          const generationNow = typeof listed.body.generation === 'number' ? listed.body.generation : 1;
          const plan = planStaleRecovery({
            outbox: outboxRef.current,
            serverActiveIds: listed.body.rows.filter((row) => !row.deleted).map((row) => row.rowId),
            serverDeletedIds: listed.body.rows.filter((row) => row.deleted).map((row) => row.rowId),
            serverChecked: Array.isArray(listed.body.acknowledgedRowIds),
            acknowledgedRowIds: listed.body.acknowledgedRowIds ?? [],
            generation: generationNow,
          });
          if (typeof listed.body.generation === 'number') setGeneration(listed.body.generation);
          setCursor(listed.body.cursor);
          if (listed.body.rows.length > 0) await applyRemote(listed.body.rows, false);
          setOutbox(plan.outbox);
          setDetail(plan.message);
          setPhase(plan.uncertain ? 'conflict' : 'ready');
          return;
        }
        setPhase(result.status === 409 ? 'conflict' : 'offline');
        setDetail(
          result.status === 409
            ? '다른 기기에서 같은 주문을 바꿔 이 변경을 저장하지 못했습니다.'
            : '서버에 저장하지 못한 주문이 있습니다. 연결이 돌아오면 다시 보냅니다.',
        );
        if (result.status === 409) {
          setOutbox((prev) => prev.filter((entry) => entry.requestId !== item.requestId));
        } else {
          window.setTimeout(() => setFlushNonce((value) => value + 1), RETRY_MS);
        }
        return;
      }
      // 저장 응답의 cursor로 바로 올리면, 그사이 다른 기기가 먼저 저장한 변경을 건너뛴다.
      // 다음 조회의 이전 cursor로 변경분을 받아 반영한 뒤에 cursor를 갱신한다.
      void pull(false);
      setRevisions((prev) => {
        const next = { ...prev };
        for (const row of result.rows) next[row.rowId] = row.revision;
        return next;
      });
      setLinked((prev) => {
        const next = new Set(prev);
        for (const row of result.rows) {
          if (row.deleted) next.delete(row.rowId);
          else next.add(row.rowId);
        }
        return [...next];
      });
      setServerIds((prev) => {
        const next = new Set(prev);
        for (const row of result.rows) {
          if (row.deleted) next.delete(row.rowId);
          else next.add(row.rowId);
        }
        return [...next];
      });
      setOutbox((prev) => prev.filter((entry) => entry.requestId !== item.requestId));
      setPhase('ready');
    });
  }, [args.active, args.userId, flushNonce, outbox]);

  useEffect(() => {
    if (!args.active) return;
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      void pull(false);
    };
    const timer = window.setInterval(tick, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void pull(false);
    };
    const onOnline = () => {
      setFlushNonce((value) => value + 1);
      void pull(false);
    };
    window.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [args.active, pull]);

  const adoptLocal = useCallback(() => {
    const current = argsRef.current;
    const known = new Set([...linked, ...serverIds, ...outbox.flatMap((item) => item.rows.map((row) => row.rowId))]);
    const rows = current.previewRows.filter((row) => current.snapshots[row.rowId] && !known.has(row.rowId));
    if (rows.length === 0) {
      setPhase('ready');
      setDetail(null);
      return;
    }
    setOutbox((prev) => [
      ...prev,
      {
        requestId: requestId(),
        issuedAt: new Date().toISOString(),
        workspaceGeneration: generation,
        operation: 'append',
        rows: rows.map((row) => ({
          rowId: row.rowId,
          standardRow: current.snapshots[row.rowId],
          customColumns: current.customColumns[row.rowId] ?? [],
        })),
      },
    ]);
    setInitialized(true);
    initializedRef.current = true;
    setPhase('saving');
    setDetail(null);
  }, [generation, linked, outbox, serverIds]);

  const markExported = useCallback((ids: string[]) => {
    const drop = new Set(ids);
    const current = argsRef.current;
    if (current.editingRowId && drop.has(current.editingRowId)) {
      setDetail('다운로드가 끝난 주문을 편집 중입니다. 편집을 마치면 작업 목록에서 빠집니다.');
    }
    current.setPreviewRows(
      current.previewRows.filter((row) => !drop.has(row.rowId) || row.rowId === current.editingRowId),
    );
    const snapshots = { ...current.snapshots };
    const custom = { ...current.customColumns };
    for (const id of ids) {
      if (id === current.editingRowId) continue;
      delete snapshots[id];
      delete custom[id];
    }
    current.setSnapshots(snapshots);
    current.setCustomColumns(custom);
    setLinked((prev) => prev.filter((id) => !drop.has(id)));
    setServerIds((prev) => prev.filter((id) => !drop.has(id)));
  }, []);

  const useServer = useCallback(() => {
    setOutbox([]);
    setInitialized(false);
    initializedRef.current = false;
    void pull(true);
  }, [pull]);

  return {
    phase: args.active ? phase : 'ready',
    detail: args.active ? detail : null,
    countLabel: `전체 작업 주문 ${args.previewRows.length}건`,
    syncNow: () => {
      setFlushNonce((value) => value + 1);
      void pull(false);
    },
    adoptLocal,
    useServer,
    revisions,
    linkedIds: linked,
    pendingChanges: outbox.length,
    unsharedCount: countUnsharedPreviewRows({
      previewIds: args.previewRows.map((row) => row.rowId),
      snapshots: args.snapshots,
    }),
    markExported,
  };
}
