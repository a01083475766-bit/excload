import { guardWorkspacePayload } from '@/app/lib/workspace-settings/content-guard';
import { isWorkspaceSettingKey, type WorkspaceSettingKey } from '@/app/lib/workspace-settings/constants';
import {
  decryptWorkspaceSetting,
  encryptWorkspaceSetting,
  hashCanonical,
  isWorkspaceSettingsEncryptionConfigured,
  workspaceSettingsAad,
  WORKSPACE_SETTINGS_KEY_VERSION,
} from '@/app/lib/workspace-settings/crypto';
import {
  evaluateWorkspaceDelete,
  evaluateWorkspacePut,
  type SettingRowSnapshot,
} from '@/app/lib/workspace-settings/put-policy';

export type WorkspaceSettingRecord = SettingRowSnapshot & {
  key: string;
  payloadCiphertext: string | null;
  payloadIv: string | null;
  payloadAuthTag: string | null;
  encryptionKeyVersion: number;
};

export type WorkspaceSettingsDb = {
  findMany(args: { where: { userId: string } }): Promise<WorkspaceSettingRecord[]>;
  findUnique(args: {
    where: { userId_key: { userId: string; key: string } };
  }): Promise<WorkspaceSettingRecord | null>;
  create(args: { data: Record<string, unknown> }): Promise<WorkspaceSettingRecord>;
  update(args: {
    where: { userId_key: { userId: string; key: string } };
    data: Record<string, unknown>;
  }): Promise<WorkspaceSettingRecord>;
  /** revision이 기대값인 행만 갱신한다. 다른 요청이 먼저 쓰면 null이다. */
  compareAndSet(args: {
    where: { userId: string; key: string; revision: number };
    data: Record<string, unknown>;
  }): Promise<WorkspaceSettingRecord | null>;
};

export type PublicSetting = {
  key: WorkspaceSettingKey;
  revision: number;
  deletedAt: string | null;
  payload: unknown | null;
};

export type SettingMutationResult =
  | { ok: true; setting: PublicSetting; replayed?: boolean; unchanged?: boolean }
  | { ok: false; status: number; error: string; revision?: number };

function toSnapshot(row: WorkspaceSettingRecord): SettingRowSnapshot {
  return {
    revision: row.revision,
    lastRequestId: row.lastRequestId,
    deletedAt: row.deletedAt,
    payloadHash: row.payloadHash,
  };
}

function decryptPayload(userId: string, row: WorkspaceSettingRecord): unknown | null {
  if (row.deletedAt || !row.payloadCiphertext || !row.payloadIv || !row.payloadAuthTag) {
    return null;
  }
  if (row.encryptionKeyVersion !== WORKSPACE_SETTINGS_KEY_VERSION) {
    throw new Error('unsupported-key-version');
  }
  const plaintext = decryptWorkspaceSetting(
    {
      ciphertext: row.payloadCiphertext,
      iv: row.payloadIv,
      authTag: row.payloadAuthTag,
    },
    workspaceSettingsAad(userId, row.key),
  );
  return JSON.parse(plaintext) as unknown;
}

export function toPublicSetting(userId: string, row: WorkspaceSettingRecord): PublicSetting {
  if (!isWorkspaceSettingKey(row.key)) {
    throw new Error('unknown-setting-key');
  }
  return {
    key: row.key,
    revision: row.revision,
    deletedAt: row.deletedAt,
    payload: decryptPayload(userId, row),
  };
}

function assertReady(): SettingMutationResult | null {
  if (!isWorkspaceSettingsEncryptionConfigured()) {
    return { ok: false, status: 503, error: '암호화 설정이 없습니다.' };
  }
  return null;
}

function isUniqueConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: string; name?: string };
  return record.code === 'P2002' || record.name === 'WorkspaceSettingExists';
}

function conflict(revision?: number): SettingMutationResult {
  return {
    ok: false,
    status: 409,
    error: '다른 기기에서 먼저 저장된 설정이 있습니다.',
    revision,
  };
}

function replayMismatch(revision?: number): SettingMutationResult {
  return {
    ok: false,
    status: 409,
    error: '같은 요청 번호에 다른 내용이 포함되어 있습니다.',
    revision,
  };
}

export async function listWorkspaceSettings(
  db: WorkspaceSettingsDb,
  userId: string,
): Promise<PublicSetting[]> {
  const rows = await db.findMany({ where: { userId } });
  return rows.filter((row) => isWorkspaceSettingKey(row.key)).map((row) => toPublicSetting(userId, row));
}

export async function putWorkspaceSetting(
  db: WorkspaceSettingsDb,
  userId: string,
  key: string,
  input: { revision: number; requestId: string; payload: unknown },
): Promise<SettingMutationResult> {
  const blocked = assertReady();
  if (blocked) return blocked;
  if (!isWorkspaceSettingKey(key)) {
    return { ok: false, status: 400, error: '허용되지 않은 설정입니다.' };
  }
  if (!input.requestId.trim()) {
    return { ok: false, status: 400, error: '요청 ID가 필요합니다.' };
  }
  const guard = guardWorkspacePayload(key, input.payload);
  if (!guard.ok) {
    if (guard.reason === 'invalid-shape') {
      return { ok: false, status: 400, error: '허용되지 않은 설정 형식입니다.' };
    }
    return {
      ok: false,
      status: 413,
      error: guard.reason === 'too-large' ? '설정 용량이 한도를 넘습니다.' : '주문 데이터는 동기화할 수 없습니다.',
    };
  }

  const existing = await db.findUnique({ where: { userId_key: { userId, key } } });
  const decision = evaluateWorkspacePut(existing ? toSnapshot(existing) : null, {
    revision: input.revision,
    requestId: input.requestId,
    payloadHash: hashCanonical(input.payload),
  });

  if (decision.type === 'reject-replay-mismatch') {
    return replayMismatch(existing?.revision);
  }
  if (decision.type === 'reject-stale') {
    return {
      ok: false,
      status: 409,
      error: '다른 기기에서 먼저 저장된 설정이 있습니다.',
      revision: existing?.revision,
    };
  }
  if (existing && (decision.type === 'replay' || decision.type === 'unchanged')) {
    return { ok: true, setting: toPublicSetting(userId, existing), replayed: decision.type === 'replay', unchanged: decision.type === 'unchanged' };
  }

  const payloadHash = hashCanonical(input.payload);
  const encrypted = encryptWorkspaceSetting(guard.canonical, workspaceSettingsAad(userId, key));
  const data = {
    payloadCiphertext: encrypted.ciphertext,
    payloadIv: encrypted.iv,
    payloadAuthTag: encrypted.authTag,
    encryptionKeyVersion: encrypted.keyVersion,
    payloadHash,
    revision: decision.type === 'apply' ? decision.nextRevision : 1,
    lastRequestId: input.requestId,
    deletedAt: null,
  };

  const lost = async (): Promise<SettingMutationResult> => {
    const current = await db.findUnique({ where: { userId_key: { userId, key } } });
    if (!current) return conflict();
    const next = evaluateWorkspacePut(toSnapshot(current), {
      revision: input.revision,
      requestId: input.requestId,
      payloadHash,
    });
    if (next.type === 'reject-replay-mismatch') return replayMismatch(current.revision);
    if (next.type === 'replay' || next.type === 'unchanged') {
      return {
        ok: true,
        setting: toPublicSetting(userId, current),
        replayed: next.type === 'replay',
        unchanged: next.type === 'unchanged',
      };
    }
    return conflict(current.revision);
  };

  if (!existing) {
    try {
      const saved = await db.create({ data: { userId, key, ...data } });
      return { ok: true, setting: toPublicSetting(userId, saved) };
    } catch (error) {
      if (!isUniqueConflict(error)) throw error;
      return lost();
    }
  }

  const saved = await db.compareAndSet({
    where: { userId, key, revision: existing.revision },
    data,
  });
  if (!saved) return lost();
  return { ok: true, setting: toPublicSetting(userId, saved) };
}

export async function deleteWorkspaceSetting(
  db: WorkspaceSettingsDb,
  userId: string,
  key: string,
  input: { revision: number; requestId: string },
): Promise<SettingMutationResult> {
  const blocked = assertReady();
  if (blocked) return blocked;
  if (!isWorkspaceSettingKey(key)) {
    return { ok: false, status: 400, error: '허용되지 않은 설정입니다.' };
  }
  const existing = await db.findUnique({ where: { userId_key: { userId, key } } });
  const decision = evaluateWorkspaceDelete(existing ? toSnapshot(existing) : null, input);
  if (decision.type === 'missing') {
    return { ok: false, status: 404, error: '설정이 없습니다.' };
  }
  if (decision.type === 'reject-stale') {
    return { ok: false, status: 409, error: '다른 기기에서 먼저 저장된 설정이 있습니다.', revision: existing?.revision };
  }
  if (!existing) return { ok: false, status: 404, error: '설정이 없습니다.' };
  if (decision.type === 'replay') {
    return { ok: true, setting: toPublicSetting(userId, existing), replayed: true };
  }

  const saved = await db.compareAndSet({
    where: { userId, key, revision: existing.revision },
    data: {
      payloadCiphertext: null,
      payloadIv: null,
      payloadAuthTag: null,
      revision: decision.nextRevision,
      lastRequestId: input.requestId,
      deletedAt: new Date(),
    },
  });
  if (!saved) {
    const current = await db.findUnique({ where: { userId_key: { userId, key } } });
    if (!current) return { ok: false, status: 404, error: '설정이 없습니다.' };
    const next = evaluateWorkspaceDelete(toSnapshot(current), input);
    if (next.type === 'replay') {
      return { ok: true, setting: toPublicSetting(userId, current), replayed: true };
    }
    return conflict(current.revision);
  }
  return { ok: true, setting: toPublicSetting(userId, saved) };
}
