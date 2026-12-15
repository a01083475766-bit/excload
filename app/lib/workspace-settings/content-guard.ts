import { WORKSPACE_SETTINGS_MAX_BYTES, type WorkspaceSettingKey } from '@/app/lib/workspace-settings/constants';
import { canonicalJson, utf8ByteLength } from '@/app/lib/workspace-settings/canonical';

const ORDER_HEADER = /받는사람|수취인|수령인|전화번호|연락처|배송지|주소/;
const PHONE = /(?:\+82[-\s]?)?0?1[016789][-\s]?\d{3,4}[-\s]?\d{4}/;
const FORBIDDEN_KEYS = new Set([
  'previewRows',
  'resultRows',
  'orderStandardRowsByRowId',
  'screenshot',
  'fileBase64',
  'blob',
  'arrayBuffer',
  'workbook',
  'rawFile',
]);
const MAPPING_HEADERS = ['상품명', '옵션명', '상품코드'];
const BRIDGE_KEYS = new Set([
  'baseHeaders',
  'courierHeaders',
  'mappedBaseHeaders',
  'unknownHeaders',
  'directHeaderMappings',
  'directSourceHeaders',
  'directBaseHeaderMappings',
]);
const TEMPLATE_KEYS = new Set(['courierType', 'headers', 'requiresSender']);
const HEADER_KEYS = new Set(['name', 'index', 'isEmpty', 'isFixed', 'fixedType']);
const RECENT_FORMAT_KEYS = new Set([
  'id',
  'createdAt',
  'columnOrder',
  'displayName',
  'bridgeFile',
  'protectedFromDeletion',
]);
const MAPPING_ITEM_KEYS = new Set(['id', 'displayName', 'createdAt', 'rows']);

export type ContentGuardResult =
  | { ok: true; canonical: string; bytes: number }
  | { ok: false; reason: 'too-large' | 'order-data' | 'invalid-shape'; bytes?: number };

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function onlyKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isNullableStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => item === null || typeof item === 'string');
}

function isNullableStringMap(value: unknown): boolean {
  const record = asRecord(value);
  if (!record) return false;
  return Object.values(record).every((item) => item === null || typeof item === 'string');
}

function containsForbidden(value: unknown): boolean {
  if (typeof value === 'string') {
    return value.startsWith('data:image/') || value.startsWith('data:application/');
  }
  if (Array.isArray(value)) return value.some((item) => containsForbidden(item));
  const record = asRecord(value);
  if (!record) return false;
  return Object.entries(record).some(([key, child]) => FORBIDDEN_KEYS.has(key) || containsForbidden(child));
}

function cellHasOrderData(value: unknown): boolean {
  const text = String(value ?? '').replace(/\s+/g, '');
  return ORDER_HEADER.test(text) || PHONE.test(String(value ?? ''));
}

function guardBridge(value: unknown): boolean {
  const record = asRecord(value);
  if (!record || !onlyKeys(record, BRIDGE_KEYS)) return false;
  if (record.baseHeaders !== undefined && !isStringArray(record.baseHeaders)) return false;
  if (record.courierHeaders !== undefined && !isStringArray(record.courierHeaders)) return false;
  if (record.unknownHeaders !== undefined && !isStringArray(record.unknownHeaders)) return false;
  if (record.directSourceHeaders !== undefined && !isStringArray(record.directSourceHeaders)) return false;
  if (record.mappedBaseHeaders !== undefined && !isNullableStringArray(record.mappedBaseHeaders)) return false;
  if (record.directHeaderMappings !== undefined && !isNullableStringMap(record.directHeaderMappings)) return false;
  if (record.directBaseHeaderMappings !== undefined && !isNullableStringMap(record.directBaseHeaderMappings)) {
    return false;
  }
  return true;
}

function guardTemplate(value: unknown): boolean {
  const record = asRecord(value);
  if (!record || !onlyKeys(record, TEMPLATE_KEYS)) return false;
  if (record.courierType !== undefined && record.courierType !== null && typeof record.courierType !== 'string') {
    return false;
  }
  if (record.requiresSender !== undefined && typeof record.requiresSender !== 'boolean') return false;
  if (record.headers === undefined) return true;
  if (!Array.isArray(record.headers)) return false;
  return record.headers.every((header) => {
    const item = asRecord(header);
    if (!item || !onlyKeys(item, HEADER_KEYS)) return false;
    if (item.name !== undefined && typeof item.name !== 'string') return false;
    if (item.index !== undefined && typeof item.index !== 'number') return false;
    if (item.isEmpty !== undefined && typeof item.isEmpty !== 'boolean') return false;
    if (item.isFixed !== undefined && typeof item.isFixed !== 'boolean') return false;
    if (
      item.fixedType !== undefined &&
      item.fixedType !== 'sender_name' &&
      item.fixedType !== 'sender_phone' &&
      item.fixedType !== 'sender_address'
    ) {
      return false;
    }
    return true;
  });
}

function isTombstone(value: unknown): boolean {
  const record = asRecord(value);
  if (!record || !onlyKeys(record, new Set(['id', 'deletedAt']))) return false;
  return typeof record.id === 'string' && record.id.trim().length > 0 && typeof record.deletedAt === 'string' && record.deletedAt.length > 0;
}

function catalogItems(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  const record = asRecord(value);
  if (!record || !Array.isArray(record.items) || !onlyKeys(record, new Set(['items', 'tombstones']))) return null;
  const tombstones = record.tombstones === undefined ? [] : record.tombstones;
  if (!Array.isArray(tombstones) || !tombstones.every(isTombstone)) return null;
  return record.items;
}

function guardWithTombstoneEnvelope(value: unknown, guardEntries: (value: unknown) => boolean): boolean {
  const record = asRecord(value);
  if (
    record &&
    Array.isArray(record.tombstones) &&
    onlyKeys(record, new Set(['entries', 'tombstones'])) &&
    record.tombstones.every(isTombstone)
  ) {
    return guardEntries(record.entries);
  }
  return guardEntries(value);
}

function guardRecentFormats(value: unknown): boolean {
  const items = catalogItems(value);
  if (!items) return false;
  return items.every((item) => {
    const record = asRecord(item);
    if (!record || !onlyKeys(record, RECENT_FORMAT_KEYS)) return false;
    if (typeof record.id !== 'string' || !record.id.trim()) return false;
    if (record.createdAt !== undefined && typeof record.createdAt !== 'string') return false;
    if (record.displayName !== undefined && typeof record.displayName !== 'string') return false;
    if (record.protectedFromDeletion !== undefined && typeof record.protectedFromDeletion !== 'boolean') return false;
    if (!isStringArray(record.columnOrder)) return false;
    if (record.bridgeFile !== undefined && !guardBridge(record.bridgeFile)) return false;
    return true;
  });
}

function guardMappingFormats(value: unknown): boolean {
  const items = catalogItems(value);
  if (!items) return false;
  const expected = [...MAPPING_HEADERS].sort().join('|');
  return items.every((item) => {
    const record = asRecord(item);
    if (!record || !onlyKeys(record, MAPPING_ITEM_KEYS)) return false;
    if (typeof record.id !== 'string' || !record.id.trim()) return false;
    if (record.displayName !== undefined && typeof record.displayName !== 'string') return false;
    if (record.createdAt !== undefined && typeof record.createdAt !== 'string') return false;
    if (!Array.isArray(record.rows) || record.rows.length === 0) return false;
    const header = record.rows[0];
    if (!Array.isArray(header)) return false;
    const names = header.map((cell) => String(cell ?? '').replace(/\s+/g, ''));
    if ([...names].sort().join('|') !== expected) return false;
    return record.rows.every((row) => {
      if (!Array.isArray(row) || row.length > MAPPING_HEADERS.length) return false;
      return row.every((cell) => {
        if (typeof cell !== 'string' && typeof cell !== 'number') return false;
        return !cellHasOrderData(cell);
      });
    });
  });
}

function guardStringMap(value: unknown): boolean {
  const record = asRecord(value);
  if (!record) return false;
  return Object.values(record).every((item) => typeof item === 'string');
}

function guardNestedMap(value: unknown): boolean {
  const record = asRecord(value);
  if (!record) return false;
  return Object.values(record).every((item) => guardStringMap(item));
}

function matchesShape(key: WorkspaceSettingKey, value: unknown): boolean {
  if (key === 'logistics_recent_mapping_formats_v1') return guardMappingFormats(value);
  if (key.endsWith('recent_excel_formats_v1')) return guardRecentFormats(value);
  if (key.endsWith('column_code_maps_v1')) return guardWithTombstoneEnvelope(value, guardNestedMap);
  return false;
}

/**
 * 허용된 키의 구조만 통과시킨다.
 * 매핑표는 상품명·옵션명·상품코드 열만 허용하고, 헤더뿐 아니라 모든 칸을 검사한다.
 * 택배 양식의 헤더 이름(받는사람 등)은 열 이름이므로 허용한다.
 */
export function guardWorkspacePayload(
  key: WorkspaceSettingKey,
  value: unknown,
): ContentGuardResult {
  if (containsForbidden(value)) return { ok: false, reason: 'order-data' };
  if (key === 'logistics_recent_mapping_formats_v1') {
    if (!guardMappingFormats(value)) return { ok: false, reason: 'order-data' };
  } else if (!matchesShape(key, value)) {
    return { ok: false, reason: 'invalid-shape' };
  }
  const canonical = canonicalJson(value);
  const bytes = utf8ByteLength(canonical);
  if (bytes > WORKSPACE_SETTINGS_MAX_BYTES) {
    return { ok: false, reason: 'too-large', bytes };
  }
  return { ok: true, canonical, bytes };
}
