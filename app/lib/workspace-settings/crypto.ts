import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { canonicalJson } from '@/app/lib/workspace-settings/canonical';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

/** 쇼핑몰 연동 키와 분리된 등록정보 키 버전. 키를 바꾸면 1씩 올린다. */
export const WORKSPACE_SETTINGS_KEY_VERSION = 1;

export type EncryptedWorkspacePayload = {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
};

export function workspaceSettingsAad(userId: string, settingKey: string): string {
  return `workspace-setting:${userId}:${settingKey}`;
}

function getWorkspaceSettingsKey(): Buffer {
  const raw = process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY?.trim();
  if (!raw) {
    throw new Error('EXCLOAD_WORKSPACE_SETTINGS_KEY 환경변수가 설정되지 않았습니다.');
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('EXCLOAD_WORKSPACE_SETTINGS_KEY는 base64로 인코딩된 32바이트 키여야 합니다.');
  }
  return key;
}

export function hashCanonical(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export function isWorkspaceSettingsEncryptionConfigured(): boolean {
  try {
    getWorkspaceSettingsKey();
    return true;
  } catch {
    return false;
  }
}

export function encryptWorkspaceSetting(
  plaintext: string,
  aad: string,
): EncryptedWorkspacePayload {
  const key = getWorkspaceSettingsKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    keyVersion: WORKSPACE_SETTINGS_KEY_VERSION,
  };
}

export function decryptWorkspaceSetting(
  payload: Pick<EncryptedWorkspacePayload, 'ciphertext' | 'iv' | 'authTag'>,
  aad: string,
): string {
  const key = getWorkspaceSettingsKey();
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(payload.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}
