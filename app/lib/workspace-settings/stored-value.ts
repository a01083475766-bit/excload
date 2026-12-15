import type { WorkspaceSettingKey } from '@/app/lib/workspace-settings/constants';

/** 동기화 본문은 JSON이다. 상품코드 선택 ID는 기기별 원문이라 여기 두지 않는다. */
const RAW_STRING_KEYS = new Set<WorkspaceSettingKey>();

export function isRawStringSetting(key: WorkspaceSettingKey): boolean {
  return RAW_STRING_KEYS.has(key);
}

export function parseStoredSetting(
  key: WorkspaceSettingKey,
  raw: string | null,
): { ok: true; value: unknown | null } | { ok: false } {
  if (raw == null || raw === '') return { ok: true, value: null };
  if (isRawStringSetting(key)) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === 'string') return { ok: true, value: parsed || null };
    } catch {
      return { ok: true, value: raw };
    }
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
}

export function serializeStoredSetting(key: WorkspaceSettingKey, payload: unknown): string | null {
  if (isRawStringSetting(key)) {
    return typeof payload === 'string' && payload ? payload : null;
  }
  return JSON.stringify(payload);
}
