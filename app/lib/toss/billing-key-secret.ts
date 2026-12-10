import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

const PREFIX = 'v1';

/** 복구용 암호문 보관 기간. 원장 행은 지우지 않고 암호문만 비운다. */
export const BILLING_KEY_RECOVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function isRecoveryCiphertextExpired(
  createdAt: Date | string | null | undefined,
  now = new Date(),
): boolean {
  if (!createdAt) return false;
  const created = createdAt instanceof Date ? createdAt : new Date(createdAt);
  if (Number.isNaN(created.getTime())) return false;
  return now.getTime() - created.getTime() >= BILLING_KEY_RECOVERY_TTL_MS;
}

function keyFromEnv(name: string): Buffer | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  try {
    const key = Buffer.from(raw, 'base64');
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

function currentEncryptionKey(): Buffer | null {
  return keyFromEnv('TOSS_BILLING_KEY_ENCRYPTION_KEY');
}

function previousEncryptionKey(): Buffer | null {
  return keyFromEnv('TOSS_BILLING_KEY_ENCRYPTION_KEY_PREVIOUS');
}

function sealWithKey(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.');
}

function openWithKey(stored: string, key: Buffer): string | null {
  const parts = stored.split('.');
  if (parts.length !== 4 || parts[0] !== PREFIX) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64url'));
    decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** 빌링키를 AES-256-GCM 암호문으로 만든다. 현재 키가 없으면 null이며 평문을 반환하지 않는다. */
export function sealBillingKey(plain: string): string | null {
  return sealRestrictedValue(plain);
}

/** 탈퇴 후 거래기록에 남기는 최소 식별값. 빌링키와 같은 키를 쓰되 평문은 반환하지 않는다. */
export function sealRestrictedValue(plain: string): string | null {
  const key = currentEncryptionKey();
  if (!key || !plain) return null;
  return sealWithKey(plain, key);
}

export function hasRestrictedSealKey(): boolean {
  return currentEncryptionKey() !== null;
}

export function openRestrictedValue(stored: string | null | undefined): string | null {
  return openBillingKey(stored);
}

/** 암호문만 연다. 현재 키 다음에 교체용 이전 키를 시도한다. 평문 저장값은 null이다. */
export function openBillingKey(stored: string | null | undefined): string | null {
  if (!stored || !stored.startsWith(`${PREFIX}.`)) return null;
  const keys = [currentEncryptionKey(), previousEncryptionKey()].filter((key): key is Buffer => Boolean(key));
  for (const key of keys) {
    const opened = openWithKey(stored, key);
    if (opened) return opened;
  }
  return null;
}

export type StoredBillingKeyResult =
  | { ok: true; billingKey: string; legacy: boolean }
  | { ok: false; code: 'BILLING_KEY_KEY_MISSING' | 'BILLING_KEY_DECRYPT_FAILED' };

/**
 * 회원 행의 저장값을 결제에 쓸 수 있는 빌링키로 연다.
 * v1 암호문은 복호화하고, 전환 전 평문은 legacy로 표시한다.
 */
export function readStoredBillingKey(stored: string | null | undefined): StoredBillingKeyResult {
  if (!stored) return { ok: false, code: 'BILLING_KEY_DECRYPT_FAILED' };
  if (!stored.startsWith(`${PREFIX}.`)) {
    return { ok: true, billingKey: stored, legacy: true };
  }
  if (!currentEncryptionKey() && !previousEncryptionKey()) {
    return { ok: false, code: 'BILLING_KEY_KEY_MISSING' };
  }
  const opened = openBillingKey(stored);
  if (!opened) return { ok: false, code: 'BILLING_KEY_DECRYPT_FAILED' };
  return { ok: true, billingKey: opened, legacy: false };
}
