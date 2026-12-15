import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'crypto';
import { canonicalJson } from '@/app/lib/workspace-settings/canonical';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

/** 등록정보 키와 분리된 주문정보 키 버전. 키를 바꾸면 1씩 올린다. */
export const ORDER_WORKSPACE_KEY_VERSION = 1;

export const COURIER_WORKSPACE_KIND = 'courier';

export type EncryptedOrderPayload = {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
};

export function orderRowAad(
  userId: string,
  workspaceId: string,
  rowId: string,
  purpose: 'row' | 'custom' | 'export',
): string {
  return `order-${purpose}:${userId}:${workspaceId}:${rowId}`;
}

function getOrderWorkspaceKey(): Buffer {
  const raw = process.env.EXCLOAD_ORDER_WORKSPACE_KEY?.trim();
  if (!raw) {
    throw new Error('EXCLOAD_ORDER_WORKSPACE_KEY 환경변수가 설정되지 않았습니다.');
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('EXCLOAD_ORDER_WORKSPACE_KEY는 base64로 인코딩된 32바이트 키여야 합니다.');
  }
  return key;
}

export function isOrderWorkspaceEncryptionConfigured(): boolean {
  try {
    getOrderWorkspaceKey();
    return true;
  } catch {
    return false;
  }
}

export function encryptOrderPayload(plaintext: string, aad: string): EncryptedOrderPayload {
  const key = getOrderWorkspaceKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    keyVersion: ORDER_WORKSPACE_KEY_VERSION,
  };
}

export function decryptOrderPayload(
  payload: Pick<EncryptedOrderPayload, 'ciphertext' | 'iv' | 'authTag'>,
  aad: string,
): string {
  const key = getOrderWorkspaceKey();
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(payload.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

/** 전화번호·주소가 일반 해시로 노출되지 않도록 키 기반 검증값만 만든다. */
export function orderPayloadMac(value: unknown): string {
  return createHmac('sha256', getOrderWorkspaceKey()).update(canonicalJson(value)).digest('hex');
}
