/**
 * 등록 양식의 정의와 삭제 기록.
 * 화면의 localStorage 값은 계속 배열이고, 삭제 기록은 별도 키와 동기화 본문에 둔다.
 */

export const DISPLAY_ONLY_FORMAT_IDS = new Set([
  'default-cj-courier-v1',
  'default-smartstore-invoice-v1',
]);

export type FormatTombstone = {
  id: string;
  deletedAt: string;
};

export function isDisplayOnlyFormatId(id: string | null | undefined): boolean {
  return Boolean(id && DISPLAY_ONLY_FORMAT_IDS.has(id));
}

export function formatItemId(item: unknown): string | null {
  if (!item || typeof item !== 'object') return null;
  const id = (item as { id?: unknown }).id;
  return typeof id === 'string' && id.trim() ? id : null;
}

export function formatCreatedAt(item: unknown): string {
  if (!item || typeof item !== 'object') return '';
  const createdAt = (item as { createdAt?: unknown }).createdAt;
  return typeof createdAt === 'string' ? createdAt : '';
}

export function mergeTombstoneList(...groups: FormatTombstone[][]): FormatTombstone[] {
  const byId = new Map<string, FormatTombstone>();
  for (const list of groups) {
    for (const tomb of list) {
      if (!tomb?.id || isDisplayOnlyFormatId(tomb.id) || !tomb.deletedAt) continue;
      const current = byId.get(tomb.id);
      if (!current || tomb.deletedAt > current.deletedAt) byId.set(tomb.id, { id: tomb.id, deletedAt: tomb.deletedAt });
    }
  }
  return [...byId.values()].sort((left, right) => left.id.localeCompare(right.id));
}

export function parseTombstones(value: unknown): FormatTombstone[] {
  if (!Array.isArray(value)) return [];
  const items: FormatTombstone[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const id = (entry as { id?: unknown }).id;
    const deletedAt = (entry as { deletedAt?: unknown }).deletedAt;
    if (typeof id !== 'string' || !id.trim() || typeof deletedAt !== 'string' || !deletedAt) continue;
    items.push({ id, deletedAt });
  }
  return mergeTombstoneList(items);
}

export function readFormatCatalog(value: unknown): { items: unknown[]; tombstones: FormatTombstone[] } | null {
  if (Array.isArray(value)) return { items: value, tombstones: [] };
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.items)) return null;
  if (Object.keys(record).some((key) => key !== 'items' && key !== 'tombstones')) return null;
  return { items: record.items, tombstones: parseTombstones(record.tombstones) };
}

export function sortFormatItems(items: unknown[]): unknown[] {
  return [...items].sort((left, right) => (formatItemId(left) ?? '').localeCompare(formatItemId(right) ?? ''));
}

export function tombstoneStorageKey(baseKey: string, userId: string): string {
  return `excload_format_tombstones:${baseKey}:${userId}`;
}

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage;
}

export function readFormatTombstones(baseKey: string, userId: string | null): FormatTombstone[] {
  const store = storage();
  if (!store || !userId) return [];
  try {
    const raw = store.getItem(tombstoneStorageKey(baseKey, userId));
    return raw ? parseTombstones(JSON.parse(raw) as unknown) : [];
  } catch {
    return [];
  }
}

export function writeFormatTombstones(baseKey: string, userId: string, tombstones: FormatTombstone[]): void {
  const store = storage();
  if (!store) return;
  const key = tombstoneStorageKey(baseKey, userId);
  const next = mergeTombstoneList(tombstones);
  if (next.length === 0) {
    store.removeItem(key);
    return;
  }
  store.setItem(key, JSON.stringify(next));
}

export function rememberFormatTombstone(baseKey: string, userId: string | null, id: string): void {
  if (!userId || !id || isDisplayOnlyFormatId(id)) return;
  writeFormatTombstones(baseKey, userId, [
    ...readFormatTombstones(baseKey, userId),
    { id, deletedAt: new Date().toISOString() },
  ]);
}

export function clearFormatTombstone(baseKey: string, userId: string | null, id: string): void {
  if (!userId || !id) return;
  writeFormatTombstones(
    baseKey,
    userId,
    readFormatTombstones(baseKey, userId).filter((item) => item.id !== id),
  );
}
