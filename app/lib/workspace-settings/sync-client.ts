'use client';

import {
  hasPersistableWorkspaceInput,
  loadPreviewWorkspace,
  type PreviewWorkspacePageKey,
} from '@/app/lib/preview-workspace-session';
import { readLocalStorageWithLegacyMigrate } from '@/app/lib/scoped-local-storage';
import {
  previewPagesForSetting,
  WORKSPACE_SETTING_DEFINITIONS,
  WORKSPACE_SETTING_KEYS,
  type WorkspaceSettingKey,
} from '@/app/lib/workspace-settings/constants';
import { canonicalJson } from '@/app/lib/workspace-settings/canonical';
import { parseStoredSetting, serializeStoredSetting } from '@/app/lib/workspace-settings/stored-value';
import { isWorkspaceSettingsSyncClientEnabled } from '@/app/lib/workspace-settings/flags';

/** 서버 capability가 허용한 뒤에만 true. 기본은 false. */
let workspaceSettingsClientAllowed = false;

export function setWorkspaceSettingsClientAllowed(allowed: boolean): void {
  workspaceSettingsClientAllowed = allowed;
}

function isWorkspaceSettingsClientRuntimeEnabled(): boolean {
  return isWorkspaceSettingsSyncClientEnabled() && workspaceSettingsClientAllowed;
}
import {
  readFormatTombstones,
  writeFormatTombstones,
  type FormatTombstone,
} from '@/app/lib/workspace-settings/format-catalog';
import {
  canonicalizeSharedPayload,
  localFormOfSharedPayload,
  planSettingSync,
  type RemoteSettingView,
} from '@/app/lib/workspace-settings/merge';
import {
  runWithoutWorkspaceSettingWrite,
  setWorkspaceSettingWriteListener,
} from '@/app/lib/workspace-settings/write-bridge';

export const WORKSPACE_SETTINGS_APPLIED_EVENT = 'excload-workspace-settings-applied';

export type WorkspaceSyncPhase = 'checking' | 'synced' | 'saving' | 'local-only' | 'conflict' | 'blocked';

export type WorkspaceSettingConflict = {
  key: WorkspaceSettingKey;
  local: unknown;
  remote: unknown;
  reason: 'different' | 'remote-deleted';
  tombstones?: FormatTombstone[];
};

type MetaEntry = { revision: number; hash: string | null };
type OutboxItem = {
  key: WorkspaceSettingKey;
  op: 'put' | 'delete';
  requestId: string;
  baseRevision: number;
  payload?: unknown;
};

type StatusSnapshot = {
  phase: WorkspaceSyncPhase;
  conflicts: WorkspaceSettingConflict[];
  blockedKeys: WorkspaceSettingKey[];
  notice: string | null;
};

const listeners = new Set<() => void>();
let snapshot: StatusSnapshot = { phase: 'checking', conflicts: [], blockedKeys: [], notice: null };
const MIN_PULL_MS = 15000;
const MIN_FORCE_PULL_MS = 2000;
let lastPullAt = 0;
let hydratedUserId: string | null = null;
let hydrationPromise: Promise<void> | null = null;
let hydrationUserId: string | null = null;
let activeUserId: string | null = null;
const timers = new Map<string, number>();
let deferredDownloads: Array<{ userId: string; key: WorkspaceSettingKey; payload: unknown }> = [];
let conflictRefresh = false;

function emit() {
  listeners.forEach((listener) => listener());
}

export function subscribeWorkspaceSettingsStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getWorkspaceSettingsStatus(): StatusSnapshot {
  return snapshot;
}

function setSnapshot(next: StatusSnapshot) {
  snapshot = next;
  emit();
}

function metaKey(userId: string) {
  return `excload_workspace_settings_meta:${userId}`;
}
function outboxKey(userId: string) {
  return `excload_workspace_settings_outbox:${userId}`;
}
function conflictKey(userId: string) {
  return `excload_workspace_settings_conflicts:${userId}`;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value));
}

function localStorageKey(base: WorkspaceSettingKey, userId: string): string {
  const scope = WORKSPACE_SETTING_DEFINITIONS[base].scope;
  return scope === 'colon' ? `${base}:${userId}` : `${base}_${userId}`;
}

function readLocalRaw(base: WorkspaceSettingKey, userId: string): string | null {
  if (WORKSPACE_SETTING_DEFINITIONS[base].scope === 'colon') {
    return readLocalStorageWithLegacyMigrate(base, userId);
  }
  return localStorage.getItem(localStorageKey(base, userId));
}

function writeLocalValue(base: WorkspaceSettingKey, userId: string, payload: unknown) {
  const serialized = serializeStoredSetting(base, payload);
  runWithoutWorkspaceSettingWrite(() => {
    const storageKey = localStorageKey(base, userId);
    if (serialized == null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, serialized);
  });
}

function readMeta(userId: string): Record<string, MetaEntry> {
  return readJson(metaKey(userId), {});
}

function writeMeta(userId: string, meta: Record<string, MetaEntry>) {
  writeJson(metaKey(userId), meta);
}

function readOutbox(userId: string): OutboxItem[] {
  return readJson<OutboxItem[]>(outboxKey(userId), []).filter((item) => item.key);
}

function writeOutbox(userId: string, items: OutboxItem[]) {
  writeJson(outboxKey(userId), items);
}

function readConflicts(userId: string): WorkspaceSettingConflict[] {
  return readJson<WorkspaceSettingConflict[]>(conflictKey(userId), []);
}

function writeConflicts(userId: string, conflicts: WorkspaceSettingConflict[]) {
  writeJson(conflictKey(userId), conflicts);
}

function refreshPhase(userId: string, saving: boolean) {
  const conflicts = readConflicts(userId);
  const blockedKeys = snapshot.blockedKeys;
  const pending = readOutbox(userId).length > 0;
  let phase: WorkspaceSyncPhase = 'synced';
  if (conflicts.length > 0) phase = 'conflict';
  else if (pending) phase = saving ? 'saving' : 'local-only';
  else if (blockedKeys.length > 0) phase = 'blocked';
  else if (saving) phase = 'saving';
  setSnapshot({ phase, conflicts, blockedKeys, notice: snapshot.notice });
}

function previewBlocks(userId: string, key: WorkspaceSettingKey): boolean {
  if (!WORKSPACE_SETTING_DEFINITIONS[key].live) return false;
  return previewPagesForSetting(key).some((page) => {
    const snap = loadPreviewWorkspace(page as PreviewWorkspacePageKey, userId);
    if (!snap) return false;
    return snap.previewRows.length > 0 || hasPersistableWorkspaceInput(snap.input);
  });
}

function newRequestId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `req_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

async function apiGet(): Promise<{ settings: Array<RemoteSettingView & { key: string }> } | null> {
  const response = await fetch('/api/user/workspace-settings', { credentials: 'include' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('load-failed');
  return (await response.json()) as { settings: Array<RemoteSettingView & { key: string }> };
}

async function apiPut(key: WorkspaceSettingKey, body: OutboxItem): Promise<
  | { ok: true; revision: number; hash: string | null }
  | { ok: false; status: number }
> {
  const response = await fetch(`/api/user/workspace-settings/${encodeURIComponent(key)}`, {
    method: body.op === 'delete' ? 'DELETE' : 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      revision: body.baseRevision,
      requestId: body.requestId,
      payload: body.payload,
    }),
  });
  if (!response.ok) return { ok: false, status: response.status };
  const data = (await response.json()) as { setting?: { revision?: number } };
  const hash = body.payload === undefined ? null : canonicalJson(body.payload);
  return { ok: true, revision: data.setting?.revision ?? body.baseRevision, hash };
}

function dispatchApplied(keys: WorkspaceSettingKey[]) {
  if (keys.length === 0 || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(WORKSPACE_SETTINGS_APPLIED_EVENT, { detail: { keys } }));
}

function rememberRemote(userId: string, key: WorkspaceSettingKey, remote: RemoteSettingView | null) {
  const meta = readMeta(userId);
  meta[key] = { revision: remote?.revision ?? 0, hash: remote?.payload == null ? null : canonicalJson(remote.payload) };
  writeMeta(userId, meta);
}

async function applyPlan(
  userId: string,
  key: WorkspaceSettingKey,
  localRaw: string | null,
  remote: RemoteSettingView | null,
  blocked: WorkspaceSettingKey[],
): Promise<WorkspaceSettingKey | null> {
  writeOutbox(userId, readOutbox(userId).filter((entry) => entry.key !== key));
  const plan = planSettingSync({
    key,
    localRaw,
    remote,
    skipDownload: previewBlocks(userId, key),
    localTombstones: readFormatTombstones(key, userId),
  });
  if (plan.action === 'noop') {
    rememberRemote(userId, key, remote);
    return null;
  }
  if (plan.action === 'blocked') {
    blocked.push(key);
    return null;
  }
  if (plan.action === 'conflict') {
    const conflicts = readConflicts(userId).filter((item) => item.key !== key);
    conflicts.push({
      key,
      local: plan.local,
      remote: plan.remote,
      reason: plan.reason,
      tombstones: plan.tombstones,
    });
    writeConflicts(userId, conflicts);
    rememberRemote(userId, key, remote);
    return null;
  }
  if (plan.action === 'defer-download') {
    deferredDownloads = deferredDownloads.filter((item) => !(item.userId === userId && item.key === key));
    deferredDownloads.push({
      userId,
      key,
      payload: plan.localItems ?? localFormOfSharedPayload(key, plan.payload),
    });
    if (plan.tombstones) writeFormatTombstones(key, userId, plan.tombstones);
    rememberRemote(userId, key, remote);
    return null;
  }
  if (plan.action === 'download') {
    writeLocalValue(key, userId, plan.localItems ?? localFormOfSharedPayload(key, plan.payload));
    if (plan.tombstones) writeFormatTombstones(key, userId, plan.tombstones);
    if (plan.notice) snapshot = { ...snapshot, notice: plan.notice };
    rememberRemote(userId, key, remote);
    return key;
  }
  const storedLocal = plan.localItems ?? localFormOfSharedPayload(key, plan.payload);
  const current = localRaw ? safeParse(localRaw) : null;
  if (!sameJson(current, storedLocal)) {
    writeLocalValue(key, userId, storedLocal);
  }
  const meta = readMeta(userId);
  const item: OutboxItem = {
    key,
    op: 'put',
    requestId: newRequestId(),
    baseRevision: remote?.revision ?? meta[key]?.revision ?? 0,
    payload: plan.payload,
  };
  const outbox = readOutbox(userId).filter((entry) => entry.key !== key);
  outbox.push(item);
  writeOutbox(userId, outbox);
  return sameJson(current, storedLocal) ? null : key;
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function sameJson(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export function isWorkspaceSettingsHydrated(userId: string | null): boolean {
  return Boolean(userId) && hydratedUserId === userId;
}

export function resetWorkspaceSettingsHydration(): void {
  hydratedUserId = null;
  hydrationPromise = null;
  hydrationUserId = null;
  activeUserId = null;
  deferredDownloads = [];
  conflictRefresh = false;
  lastPullAt = 0;
  setSnapshot({ phase: 'checking', conflicts: [], blockedKeys: [], notice: null });
}

async function flushOutbox(userId: string): Promise<void> {
  if (activeUserId !== userId) return;
  const items = readOutbox(userId);
  if (items.length === 0) {
    refreshPhase(userId, false);
    return;
  }
  refreshPhase(userId, true);
  const remain: OutboxItem[] = [];
  for (const item of items) {
    if (activeUserId !== userId) {
      remain.push(item);
      continue;
    }
    try {
      const result = await apiPut(item.key, item);
      if (result.ok) {
        const meta = readMeta(userId);
        meta[item.key] = { revision: result.revision, hash: result.hash };
        writeMeta(userId, meta);
        const conflicts = readConflicts(userId).filter((conflict) => conflict.key !== item.key);
        writeConflicts(userId, conflicts);
        continue;
      }
      if (result.status === 400 || result.status === 409 || result.status === 413) {
        remain.length = 0;
        writeOutbox(userId, []);
        if (result.status === 409 && !conflictRefresh) {
          conflictRefresh = true;
          try {
            await waitForWorkspaceSettingsHydration(userId, true);
          } finally {
            conflictRefresh = false;
          }
        }
        return;
      }
      remain.push(item);
    } catch {
      remain.push(item);
    }
  }
  writeOutbox(userId, remain);
  refreshPhase(userId, false);
}

function applyDeferred(userId: string): WorkspaceSettingKey[] {
  const applied: WorkspaceSettingKey[] = [];
  const keep: typeof deferredDownloads = [];
  for (const item of deferredDownloads) {
    if (item.userId !== userId) {
      keep.push(item);
      continue;
    }
    if (previewBlocks(userId, item.key)) {
      keep.push(item);
      continue;
    }
    writeLocalValue(item.key, userId, item.payload);
    applied.push(item.key);
  }
  deferredDownloads = keep;
  return applied;
}

export async function waitForWorkspaceSettingsHydration(
  userId: string | null,
  force = false,
): Promise<void> {
  if (!isWorkspaceSettingsClientRuntimeEnabled() || !userId) return;
  if (!force && hydratedUserId === userId) return;
  if (!force && hydrationPromise && hydrationUserId === userId) return hydrationPromise;
  activeUserId = userId;
  hydrationUserId = userId;
  setSnapshot({
    phase: 'checking',
    conflicts: readConflicts(userId),
    blockedKeys: snapshot.blockedKeys,
    notice: snapshot.notice,
  });
  lastPullAt = Date.now();
  hydrationPromise = (async () => {
    const blocked: WorkspaceSettingKey[] = [];
    const written: WorkspaceSettingKey[] = [];
    try {
      const remote = await apiGet();
      if (activeUserId !== userId) return;
      if (remote == null) {
        hydratedUserId = userId;
        setSnapshot({ phase: 'local-only', conflicts: readConflicts(userId), blockedKeys: [], notice: snapshot.notice });
        return;
      }
      const byKey = new Map(remote.settings.map((item) => [item.key, item]));
      for (const key of WORKSPACE_SETTING_KEYS) {
        if (activeUserId !== userId) return;
        const remoteItem = byKey.get(key);
        const view: RemoteSettingView | null = remoteItem
          ? {
              payload: remoteItem.payload,
              deletedAt: remoteItem.deletedAt,
              payloadHash: remoteItem.payloadHash ?? null,
              revision: remoteItem.revision,
            }
          : null;
        const changed = await applyPlan(userId, key, readLocalRaw(key, userId), view, blocked);
        if (changed) written.push(changed);
      }
      snapshot = { ...snapshot, blockedKeys: blocked };
      await flushOutbox(userId);
      written.push(...applyDeferred(userId));
      if (activeUserId !== userId) return;
      dispatchApplied(written);
      hydratedUserId = userId;
      refreshPhase(userId, false);
    } catch {
      if (activeUserId !== userId) return;
      hydratedUserId = userId;
      setSnapshot({ phase: 'local-only', conflicts: readConflicts(userId), blockedKeys: blocked, notice: snapshot.notice });
    }
  })();
  return hydrationPromise;
}

function schedule(userId: string, key: WorkspaceSettingKey, op: 'set' | 'delete') {
  const timerId = `${userId}:${key}`;
  const existing = timers.get(timerId);
  if (existing) window.clearTimeout(existing);
  const handle = window.setTimeout(() => {
    timers.delete(timerId);
    if (readConflicts(userId).some((item) => item.key === key)) {
      refreshPhase(userId, false);
      return;
    }
    const meta = readMeta(userId);
    const tombstones = readFormatTombstones(key, userId);
    let payload: unknown = null;
    if (op !== 'delete') {
      const parsed = parseStoredSetting(key, readLocalRaw(key, userId));
      if (!parsed.ok) {
        setSnapshot({ ...snapshot, phase: 'local-only' });
        return;
      }
      if (parsed.value == null) {
        refreshPhase(userId, false);
        return;
      }
      payload = canonicalizeSharedPayload(key, parsed.value, tombstones);
    }
    if (payload != null && meta[key]?.hash && canonicalJson(payload) === meta[key].hash) {
      refreshPhase(userId, false);
      return;
    }
    const kind = WORKSPACE_SETTING_DEFINITIONS[key].kind;
    const emptyList = Array.isArray(payload) && payload.length === 0;
    const emptyRecord =
      kind !== 'format-list' &&
      payload !== null &&
      typeof payload === 'object' &&
      !Array.isArray(payload) &&
      !('tombstones' in payload) &&
      Object.keys(payload).length === 0;
    // 사용자가 삭제를 기록하지 않은 빈 목록은 첫 로그인과 같다. 서버 등록정보를 지우거나 빈 행을 만들지 않는다.
    if ((emptyList || emptyRecord) && tombstones.length === 0) {
      refreshPhase(userId, false);
      return;
    }
    const operation = op === 'delete' || payload == null ? 'delete' : 'put';
    const item: OutboxItem = {
      key,
      op: operation,
      requestId: newRequestId(),
      baseRevision: meta[key]?.revision ?? 0,
      payload: operation === 'delete' ? undefined : payload,
    };
    const outbox = readOutbox(userId).filter((entry) => entry.key !== key);
    outbox.push(item);
    writeOutbox(userId, outbox);
    setSnapshot({ ...getWorkspaceSettingsStatus(), phase: 'saving' });
    void flushOutbox(userId);
  }, 2000);
  timers.set(timerId, handle);
}

export function noteLocalWorkspaceSettingEdited(baseKey: string, userId: string | null): void {
  if (!isWorkspaceSettingsClientRuntimeEnabled() || !userId) return;
  if (!isWorkspaceSettingsHydrated(userId)) return;
  if (!(baseKey in WORKSPACE_SETTING_DEFINITIONS)) return;
  schedule(userId, baseKey as WorkspaceSettingKey, 'set');
}

setWorkspaceSettingWriteListener((baseKey, userId, op) => {
  if (!isWorkspaceSettingsClientRuntimeEnabled() || !userId) return;
  if (!isWorkspaceSettingsHydrated(userId)) return;
  if (!(baseKey in WORKSPACE_SETTING_DEFINITIONS)) return;
  if (activeUserId && activeUserId !== userId) return;
  schedule(userId, baseKey as WorkspaceSettingKey, op);
});

export async function resolveWorkspaceSettingConflict(
  userId: string,
  key: WorkspaceSettingKey,
  choice: 'local' | 'remote' | 'merge-local' | 'merge-remote',
): Promise<void> {
  const conflicts = readConflicts(userId);
  const conflict = conflicts.find((item) => item.key === key);
  if (!conflict) return;
  const revision = readMeta(userId)[key]?.revision ?? 0;
  const clearConflict = () => {
    writeConflicts(
      userId,
      conflicts.filter((item) => item.key !== key),
    );
  };

  if (choice === 'remote') {
    if (conflict.remote == null) {
      runWithoutWorkspaceSettingWrite(() => {
        localStorage.removeItem(localStorageKey(key, userId));
      });
    } else {
      writeLocalValue(key, userId, localFormOfSharedPayload(key, conflict.remote));
    }
    writeFormatTombstones(key, userId, conflict.tombstones ?? []);
    clearConflict();
    dispatchApplied([key]);
    refreshPhase(userId, false);
    return;
  }

  const { mergeSettingPayload } = await import('@/app/lib/workspace-settings/merge');
  const chosen =
    choice === 'merge-local' || choice === 'merge-remote'
      ? mergeSettingPayload(key, conflict.local, conflict.remote, choice === 'merge-local' ? 'local' : 'remote')
      : conflict.local;
  const payload = canonicalizeSharedPayload(key, chosen, conflict.tombstones ?? []);
  writeLocalValue(key, userId, localFormOfSharedPayload(key, payload));
  const tombstones = Array.isArray((payload as { tombstones?: unknown })?.tombstones)
    ? ((payload as { tombstones: FormatTombstone[] }).tombstones)
    : [];
  writeFormatTombstones(key, userId, tombstones);
  writeOutbox(userId, [
    ...readOutbox(userId).filter((entry) => entry.key !== key),
    { key, op: 'put', requestId: newRequestId(), baseRevision: revision, payload },
  ]);
  clearConflict();
  dispatchApplied([key]);
  await flushOutbox(userId);
}

export function requestWorkspaceSettingsRefresh(options?: { force?: boolean }): void {
  if (!activeUserId || !isWorkspaceSettingsClientRuntimeEnabled()) return;
  const now = Date.now();
  const minimum = options?.force ? MIN_FORCE_PULL_MS : MIN_PULL_MS;
  if (now - lastPullAt < minimum) return;
  void waitForWorkspaceSettingsHydration(activeUserId, true);
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (!activeUserId) return;
    const applied = applyDeferred(activeUserId);
    dispatchApplied(applied);
    requestWorkspaceSettingsRefresh({ force: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (!activeUserId) return;
    if (document.visibilityState === 'hidden') {
      const applied = applyDeferred(activeUserId);
      dispatchApplied(applied);
      void flushOutbox(activeUserId);
      return;
    }
    requestWorkspaceSettingsRefresh();
  });
}
