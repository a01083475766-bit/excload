/**
 * 동기화 공개 범위. 기본은 disabled이며, 잘못된 값은 전체 공개로 해석하지 않는다.
 * 허용 목록은 서버 전용 환경변수만 사용한다.
 */

export type SyncAudienceMode = 'disabled' | 'pilot' | 'all';

export type SyncAudienceUser = {
  id: string;
  email?: string | null;
};

function splitList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function readSyncAudienceMode(
  env: Record<string, string | undefined> = process.env,
): SyncAudienceMode {
  const raw = (env.EXCLOAD_SYNC_AUDIENCE ?? '').trim().toLowerCase();
  if (raw === 'pilot' || raw === 'all') return raw;
  return 'disabled';
}

export function readPilotUserIds(
  env: Record<string, string | undefined> = process.env,
): ReadonlySet<string> {
  return new Set(splitList(env.EXCLOAD_SYNC_PILOT_USER_IDS));
}

export function readPilotEmails(
  env: Record<string, string | undefined> = process.env,
): ReadonlySet<string> {
  return new Set(splitList(env.EXCLOAD_SYNC_PILOT_EMAILS).map((email) => email.toLowerCase()));
}

/** pilot에서 목록이 비면 전원 차단. id를 우선하고, 인증된 이메일만 보조로 본다. */
export function isUserInSyncAudience(
  user: SyncAudienceUser,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const mode = readSyncAudienceMode(env);
  if (mode === 'disabled') return false;
  if (mode === 'all') return true;
  const ids = readPilotUserIds(env);
  const emails = readPilotEmails(env);
  if (ids.size === 0 && emails.size === 0) return false;
  if (ids.has(user.id)) return true;
  const email = user.email?.trim().toLowerCase();
  return Boolean(email && emails.has(email));
}
