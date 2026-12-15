import {
  WORKSPACE_SETTING_DEFINITIONS,
  type WorkspaceSettingKey,
} from '@/app/lib/workspace-settings/constants';
import { canonicalJson } from '@/app/lib/workspace-settings/canonical';
import { guardWorkspacePayload } from '@/app/lib/workspace-settings/content-guard';
import {
  formatCreatedAt,
  formatItemId,
  isDisplayOnlyFormatId,
  mergeTombstoneList,
  parseTombstones,
  readFormatCatalog,
  sortFormatItems,
  type FormatTombstone,
} from '@/app/lib/workspace-settings/format-catalog';
import { parseStoredSetting } from '@/app/lib/workspace-settings/stored-value';

export type RemoteSettingView = {
  payload: unknown | null;
  deletedAt: string | null;
  payloadHash: string | null;
  revision: number;
};

export type SyncPlan =
  | { action: 'noop' }
  | { action: 'upload'; payload: unknown; localItems?: unknown }
  | { action: 'download'; payload: unknown; localItems?: unknown; tombstones?: FormatTombstone[]; notice?: string }
  | { action: 'conflict'; local: unknown; remote: unknown; reason: 'different' | 'remote-deleted'; tombstones?: FormatTombstone[] }
  | { action: 'blocked'; reason: 'too-large' | 'order-data' | 'invalid-shape' }
  | { action: 'defer-download'; payload: unknown; localItems?: unknown; tombstones?: FormatTombstone[] };

const REMOVED_FORMAT_NOTICE =
  '다른 기기에서 삭제한 양식이 있습니다. 다음 작업 전에 사용할 양식을 다시 선택해 주세요. 현재 미리보기와 작업 내용은 유지됩니다.';

function sameValue(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function formatId(item: unknown): string | null {
  return formatItemId(item);
}

export function mergeFormatLists(
  local: unknown,
  remote: unknown,
  winner: 'local' | 'remote',
): { ok: true; value: unknown[] } | { ok: false } {
  const left = Array.isArray(local) ? local : readFormatCatalog(local)?.items ?? [];
  const right = Array.isArray(remote) ? remote : readFormatCatalog(remote)?.items ?? [];
  const preferred = winner === 'local' ? left : right;
  const fallback = winner === 'local' ? right : left;
  const byId = new Map<string, unknown>();
  const noId: unknown[] = [];
  for (const item of [...fallback, ...preferred]) {
    const id = formatId(item);
    if (!id || isDisplayOnlyFormatId(id)) {
      if (!id) noId.push(item);
      continue;
    }
    byId.set(id, item);
  }
  return { ok: true, value: [...byId.values(), ...noId] };
}

function mapsConflict(local: Record<string, unknown>, remote: Record<string, unknown>): boolean {
  for (const key of Object.keys(local)) {
    if (!(key in remote)) continue;
    if (!sameValue(local[key], remote[key])) return true;
  }
  return false;
}

export function mergeMaps(
  local: unknown,
  remote: unknown,
  winner: 'local' | 'remote',
): Record<string, unknown> {
  const left = asRecord(local) ?? readMapCatalog(local)?.entries ?? {};
  const right = asRecord(remote) ?? readMapCatalog(remote)?.entries ?? {};
  const base = winner === 'local' ? { ...right, ...left } : { ...left, ...right };
  return base;
}

function readMapCatalog(value: unknown): { entries: Record<string, unknown>; tombstones: FormatTombstone[] } | null {
  const record = asRecord(value);
  if (!record) return null;
  if (Array.isArray(record.tombstones) && record.entries && typeof record.entries === 'object' && !Array.isArray(record.entries)) {
    return { entries: record.entries as Record<string, unknown>, tombstones: parseTombstones(record.tombstones) };
  }
  return { entries: record, tombstones: [] };
}

function withoutDisplaySeeds(items: unknown[]): unknown[] {
  return items.filter((item) => !isDisplayOnlyFormatId(formatId(item)));
}

function preserveFormatOrder(previous: unknown[], next: unknown[]): unknown[] {
  const remaining = new Map<string, unknown>();
  const noId: unknown[] = [];
  for (const item of next) {
    const id = formatId(item);
    if (!id) noId.push(item);
    else remaining.set(id, item);
  }
  const ordered: unknown[] = [];
  for (const item of previous) {
    const id = formatId(item);
    if (!id || !remaining.has(id)) continue;
    ordered.push(remaining.get(id));
    remaining.delete(id);
  }
  const rest = [...remaining.entries()].sort((left, right) => left[0].localeCompare(right[0])).map((entry) => entry[1]);
  return [...ordered, ...rest, ...noId];
}

function catalogBody(items: unknown[], tombstones: FormatTombstone[]): unknown {
  const sorted = sortFormatItems(items);
  const tombs = mergeTombstoneList(tombstones);
  return tombs.length > 0 ? { items: sorted, tombstones: tombs } : sorted;
}

function indexById(items: unknown[]): Map<string, unknown> {
  const byId = new Map<string, unknown>();
  for (const item of items) {
    const id = formatId(item);
    if (id) byId.set(id, item);
  }
  return byId;
}

export function canonicalizeSharedPayload(
  key: WorkspaceSettingKey,
  value: unknown,
  tombstones: FormatTombstone[] = [],
): unknown {
  const kind = WORKSPACE_SETTING_DEFINITIONS[key].kind;
  if (kind === 'format-list') {
    const items = withoutDisplaySeeds(Array.isArray(value) ? value : readFormatCatalog(value)?.items ?? []);
    const tombs = mergeTombstoneList(tombstones, readFormatCatalog(value)?.tombstones ?? []);
    const visible = items.filter((item) => {
      const id = formatId(item);
      const tomb = tombs.find((entry) => entry.id === id);
      if (!tomb) return true;
      return formatCreatedAt(item) > tomb.deletedAt;
    });
    const active = tombs.filter((tomb) => !visible.some((item) => formatId(item) === tomb.id));
    return catalogBody(visible, active);
  }
  if (kind === 'nested-map') {
    const catalog = readMapCatalog(value);
    const entries = { ...(catalog?.entries ?? {}) };
    const tombs = mergeTombstoneList(tombstones, catalog?.tombstones ?? []);
    for (const tomb of tombs) delete entries[tomb.id];
    return tombs.length > 0 ? { entries, tombstones: tombs } : entries;
  }
  return value;
}

export function localFormOfSharedPayload(key: WorkspaceSettingKey, payload: unknown): unknown {
  const kind = WORKSPACE_SETTING_DEFINITIONS[key].kind;
  if (kind === 'format-list') return readFormatCatalog(payload)?.items ?? payload;
  if (kind === 'nested-map') return readMapCatalog(payload)?.entries ?? payload;
  return payload;
}

export function mergeSettingPayload(
  key: WorkspaceSettingKey,
  local: unknown,
  remote: unknown,
  winner: 'local' | 'remote',
): unknown {
  const kind = WORKSPACE_SETTING_DEFINITIONS[key].kind;
  if (kind === 'format-list') {
    const merged = mergeFormatLists(local, remote, winner);
    return merged.ok ? merged.value : winner === 'local' ? local : remote;
  }
  if (kind === 'nested-map') {
    return mergeMaps(local, remote, winner);
  }
  return winner === 'local' ? local : remote;
}

function planFormatList(input: {
  key: WorkspaceSettingKey;
  local: unknown;
  remotePayload: unknown | null;
  localTombstones: FormatTombstone[];
  skipDownload: boolean;
}): SyncPlan {
  const localMissing = input.local == null;
  const localItems = Array.isArray(input.local) ? input.local : [];
  if ((localMissing || localItems.length === 0) && input.remotePayload == null && input.localTombstones.length === 0) {
    return { action: 'noop' };
  }
  if (input.remotePayload != null && !readFormatCatalog(input.remotePayload)) {
    return { action: 'conflict', local: input.local, remote: input.remotePayload, reason: 'different' };
  }
  const remoteCatalog = input.remotePayload == null
    ? { items: [], tombstones: [] as FormatTombstone[] }
    : readFormatCatalog(input.remotePayload)!;
  const sharedLocal = withoutDisplaySeeds(localItems);
  if (sharedLocal.length === 0 && input.remotePayload == null && input.localTombstones.length === 0) {
    return { action: 'noop' };
  }
  const remoteItems = withoutDisplaySeeds(remoteCatalog.items);
  const tombstones = mergeTombstoneList(input.localTombstones, remoteCatalog.tombstones);
  const localById = indexById(sharedLocal);
  const remoteById = indexById(remoteItems);

  for (const tomb of tombstones) {
    const versions = [localById.get(tomb.id), remoteById.get(tomb.id)].filter((item) => item !== undefined);
    if (versions.some((item) => formatCreatedAt(item) > tomb.deletedAt)) {
      return { action: 'conflict', local: sharedLocal, remote: remoteItems, reason: 'different', tombstones };
    }
  }

  const droppedIds = new Set(tombstones.map((tomb) => tomb.id));
  for (const id of droppedIds) {
    localById.delete(id);
    remoteById.delete(id);
  }
  for (const id of new Set([...localById.keys(), ...remoteById.keys()])) {
    const left = localById.get(id);
    const right = remoteById.get(id);
    if (left && right && !sameValue(left, right)) {
      return { action: 'conflict', local: sharedLocal, remote: remoteItems, reason: 'different', tombstones };
    }
  }

  const kept = [...new Set([...localById.keys(), ...remoteById.keys()])]
    .sort((left, right) => left.localeCompare(right))
    .map((id) => localById.get(id) ?? remoteById.get(id));
  const mergedBody = catalogBody(kept, tombstones);
  const remoteBody = input.remotePayload == null
    ? null
    : catalogBody(
        remoteItems.filter((item) => !droppedIds.has(formatId(item) ?? '')),
        remoteCatalog.tombstones,
      );
  const localBody = localMissing
    ? null
    : catalogBody(
        sharedLocal.filter((item) => !droppedIds.has(formatId(item) ?? '')),
        input.localTombstones,
      );
  const seeds = localItems.filter((item) => isDisplayOnlyFormatId(formatId(item)));
  const localStored = [...seeds, ...preserveFormatOrder(localItems, kept)];
  const removedByRemote = sharedLocal.filter((item) => {
    const id = formatId(item);
    return Boolean(id && droppedIds.has(id) && !input.localTombstones.some((tomb) => tomb.id === id));
  });
  const notice = removedByRemote.length > 0 ? REMOVED_FORMAT_NOTICE : undefined;

  if (sameValue(mergedBody, remoteBody) && sameValue(mergedBody, localBody)) return { action: 'noop' };
  if (sameValue(mergedBody, remoteBody)) {
    if (input.skipDownload) return { action: 'defer-download', payload: mergedBody, localItems: localStored, tombstones };
    return { action: 'download', payload: mergedBody, localItems: localStored, tombstones, notice };
  }
  const guard = guardWorkspacePayload(input.key, mergedBody);
  if (!guard.ok) return { action: 'blocked', reason: guard.reason === 'too-large' ? 'too-large' : guard.reason };
  return { action: 'upload', payload: mergedBody, localItems: localStored };
}

function planKeyedRecords(input: {
  key: WorkspaceSettingKey;
  local: unknown;
  remotePayload: unknown | null;
  localTombstones: FormatTombstone[];
  skipDownload: boolean;
}): SyncPlan {
  const localMissing = input.local == null;
  const localCatalog = input.local == null ? { entries: {}, tombstones: [] as FormatTombstone[] } : readMapCatalog(input.local);
  if (input.local != null && !localCatalog) {
    return { action: 'blocked', reason: 'invalid-shape' };
  }
  if (input.remotePayload != null && !readMapCatalog(input.remotePayload)) {
    return { action: 'conflict', local: input.local, remote: input.remotePayload, reason: 'different' };
  }
  const remoteCatalog = input.remotePayload == null
    ? { entries: {}, tombstones: [] as FormatTombstone[] }
    : readMapCatalog(input.remotePayload)!;
  const tombstones = mergeTombstoneList(input.localTombstones, remoteCatalog.tombstones);
  const localEntries = { ...(localCatalog?.entries ?? {}) };
  const remoteEntries = { ...remoteCatalog.entries };
  for (const tomb of tombstones) {
    if (tomb.id in localEntries || tomb.id in remoteEntries) {
      return {
        action: 'conflict',
        local: localEntries,
        remote: remoteEntries,
        reason: 'different',
        tombstones,
      };
    }
  }
  if (mapsConflict(localEntries, remoteEntries)) {
    return { action: 'conflict', local: localEntries, remote: remoteEntries, reason: 'different', tombstones };
  }
  const merged = mergeMaps(localEntries, remoteEntries, 'local');
  const mergedBody = tombstones.length > 0 ? { entries: merged, tombstones } : merged;
  const remoteBody = input.remotePayload == null
    ? null
    : remoteCatalog.tombstones.length > 0
      ? { entries: remoteEntries, tombstones: remoteCatalog.tombstones }
      : remoteEntries;
  const localBody = localMissing
    ? null
    : input.localTombstones.length > 0
      ? { entries: localEntries, tombstones: input.localTombstones }
      : localEntries;
  if (sameValue(mergedBody, remoteBody) && sameValue(mergedBody, localBody)) return { action: 'noop' };
  if (sameValue(mergedBody, remoteBody)) {
    if (input.skipDownload) return { action: 'defer-download', payload: mergedBody, localItems: merged, tombstones };
    return { action: 'download', payload: mergedBody, localItems: merged, tombstones };
  }
  const guard = guardWorkspacePayload(input.key, mergedBody);
  if (!guard.ok) return { action: 'blocked', reason: guard.reason === 'too-large' ? 'too-large' : guard.reason };
  return { action: 'upload', payload: mergedBody, localItems: merged };
}

export function planSettingSync(input: {
  key: WorkspaceSettingKey;
  localRaw: string | null;
  remote: RemoteSettingView | null;
  skipDownload: boolean;
  localTombstones?: FormatTombstone[];
}): SyncPlan {
  const parsed = parseStoredSetting(input.key, input.localRaw);
  if (!parsed.ok) return { action: 'blocked', reason: 'invalid-shape' };
  const local = parsed.value;
  const remoteDeleted = Boolean(input.remote?.deletedAt);
  const remotePayload = remoteDeleted ? null : (input.remote?.payload ?? null);
  const localTombstones = input.localTombstones ?? [];

  if (remoteDeleted) {
    if (local == null) return { action: 'noop' };
    return { action: 'conflict', local, remote: null, reason: 'remote-deleted' };
  }

  const kind = WORKSPACE_SETTING_DEFINITIONS[input.key].kind;
  if (kind === 'format-list') {
    return planFormatList({
      key: input.key,
      local,
      remotePayload,
      localTombstones,
      skipDownload: input.skipDownload,
    });
  }
  if ((kind === 'nested-map') && (localTombstones.length > 0 || (asRecord(remotePayload)?.tombstones && Array.isArray(asRecord(remotePayload)?.tombstones)))) {
    return planKeyedRecords({
      key: input.key,
      local,
      remotePayload,
      localTombstones,
      skipDownload: input.skipDownload,
    });
  }

  if (local == null && remotePayload == null) return { action: 'noop' };
  if (local == null && remotePayload != null) {
    if (input.skipDownload) return { action: 'defer-download', payload: remotePayload };
    return { action: 'download', payload: remotePayload };
  }
  if (local != null && remotePayload == null) {
    const guard = guardWorkspacePayload(input.key, local);
    if (!guard.ok) return { action: 'blocked', reason: guard.reason };
    return { action: 'upload', payload: local };
  }

  if (sameValue(local, remotePayload)) return { action: 'noop' };

  if ((kind === 'nested-map') && asRecord(local) && asRecord(remotePayload)) {
    const left = asRecord(local)!;
    const right = asRecord(remotePayload)!;
    if (mapsConflict(left, right)) {
      return { action: 'conflict', local, remote: remotePayload, reason: 'different' };
    }
    const merged = mergeMaps(local, remotePayload, 'local');
    if (sameValue(merged, remotePayload)) {
      return input.skipDownload
        ? { action: 'defer-download', payload: merged }
        : { action: 'download', payload: merged };
    }
    const guard = guardWorkspacePayload(input.key, merged);
    if (!guard.ok) return { action: 'blocked', reason: guard.reason };
    return { action: 'upload', payload: merged };
  }

  return { action: 'conflict', local, remote: remotePayload, reason: 'different' };
}
