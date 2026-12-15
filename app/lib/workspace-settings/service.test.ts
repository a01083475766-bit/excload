import { beforeEach, describe, expect, it } from 'vitest';
import {
  listWorkspaceSettings,
  putWorkspaceSetting,
  type WorkspaceSettingRecord,
  type WorkspaceSettingsDb,
} from '@/app/lib/workspace-settings/service';

beforeEach(() => {
  process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY = Buffer.alloc(32, 4).toString('base64');
});

function memoryDb(initial: WorkspaceSettingRecord[] = []): WorkspaceSettingsDb & { rows: WorkspaceSettingRecord[] } {
  const rows = [...initial];
  return {
    rows,
    async findMany({ where }) {
      return rows.filter((row) => row.key && initial && true).filter(() => where.userId === 'user-1' || where.userId === 'user-2');
    },
    async findUnique({ where }) {
      return (
        rows.find((row) => row.key === where.userId_key.key && where.userId_key.userId.length > 0) ?? null
      );
    },
    async create({ data }) {
      const row = data as unknown as WorkspaceSettingRecord & { userId: string };
      rows.push(row);
      return row;
    },
    async update({ where, data }) {
      const row = rows.find((item) => item.key === where.userId_key.key);
      if (!row) throw new Error('missing');
      Object.assign(row, data);
      return row;
    },
    async compareAndSet({ where, data }) {
      const row = rows.find((item) => item.key === where.key && item.revision === where.revision);
      if (!row) return null;
      Object.assign(row, data);
      if (data.deletedAt instanceof Date) row.deletedAt = data.deletedAt.toISOString();
      return row;
    },
  };
}

describe('putWorkspaceSetting', () => {
  it('허용되지 않은 키는 저장하지 않는다', async () => {
    const db = memoryDb();
    const result = await putWorkspaceSetting(db, 'user-1', 'history-sessions', {
      revision: 0,
      requestId: 'r1',
      payload: { orders: [] },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(400);
    expect(db.rows).toHaveLength(0);
  });

  it('기기별 자동 적용 키는 저장하지 않고 기존 암호문 행을 유지한다', async () => {
    const legacy = {
      key: 'logistics_column_auto_apply_v1',
      revision: 4,
      lastRequestId: 'old',
      deletedAt: null,
      payloadHash: 'hash',
      payloadCiphertext: 'keep-cipher',
      payloadIv: 'iv',
      payloadAuthTag: 'tag',
      encryptionKeyVersion: 1,
    };
    const db = memoryDb([legacy]);
    const listed = await listWorkspaceSettings(db, 'user-1');
    expect(listed).toEqual([]);
    const result = await putWorkspaceSetting(db, 'user-1', 'logistics_column_auto_apply_v1', {
      revision: 4,
      requestId: 'new',
      payload: { 상품명: { enabled: true, kind: 'product' } },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(400);
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]?.payloadCiphertext).toBe('keep-cipher');
  });

  it('다른 요청이 먼저 저장되면 오래된 재전송을 거절한다', async () => {
    const db = memoryDb();
    const first = await putWorkspaceSetting(db, 'user-1', 'recent_excel_formats_v1', {
      revision: 0,
      requestId: 'first',
      payload: [{ id: 'fmt', columnOrder: ['상품명'] }],
    });
    expect(first.ok).toBe(true);
    const stale = await putWorkspaceSetting(db, 'user-1', 'recent_excel_formats_v1', {
      revision: 0,
      requestId: 'stale',
      payload: [{ id: 'fmt', columnOrder: ['오래된값'] }],
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.status).toBe(409);
    const replay = await putWorkspaceSetting(db, 'user-1', 'recent_excel_formats_v1', {
      revision: 0,
      requestId: 'first',
      payload: [{ id: 'fmt', columnOrder: ['바꾸면안됨'] }],
    });
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.status).toBe(409);
    expect(db.rows[0]?.revision).toBe(1);
  });

  it('암호 키가 없으면 저장하지 않는다', async () => {
    delete process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY;
    const db = memoryDb();
    const result = await putWorkspaceSetting(db, 'user-1', 'logistics_product_column_code_maps_v1', {
      revision: 0,
      requestId: 'no-key',
      payload: { group: { code: 'SENDER' } },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(503);
    expect(db.rows).toHaveLength(0);
  });

  it('매핑표에 전화번호가 있으면 저장하지 않는다', async () => {
    const db = memoryDb();
    const result = await putWorkspaceSetting(db, 'user-1', 'logistics_recent_mapping_formats_v1', {
      revision: 0,
      requestId: 'pii',
      payload: [
        {
          id: 'bad',
          rows: [
            ['상품명', '옵션명', '상품코드'],
            ['01012345678', '', 'P-1'],
          ],
        },
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(413);
    expect(db.rows).toHaveLength(0);
  });

  it('조건부 갱신이 실패하면 409이고 기존 암호문을 유지한다', async () => {
    const db = memoryDb([
      {
        key: 'recent_excel_formats_v1',
        revision: 5,
        lastRequestId: 'kept',
        deletedAt: null,
        payloadHash: 'old',
        payloadCiphertext: 'cipher-keep',
        payloadIv: 'iv',
        payloadAuthTag: 'tag',
        encryptionKeyVersion: 1,
      },
    ]);
    db.compareAndSet = async () => null;
    const result = await putWorkspaceSetting(db, 'user-1', 'recent_excel_formats_v1', {
      revision: 5,
      requestId: 'other',
      payload: [{ id: 'fmt', columnOrder: ['새값'] }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(409);
    expect(db.rows[0]?.payloadCiphertext).toBe('cipher-keep');
    expect(db.rows[0]?.revision).toBe(5);
  });

  it('최초 저장이 고유 제약에 걸리면 이미 있는 행을 덮지 않는다', async () => {
    const db = memoryDb([
      {
        key: 'recent_excel_formats_v1',
        revision: 1,
        lastRequestId: 'winner',
        deletedAt: null,
        payloadHash: 'kept-hash',
        payloadCiphertext: 'cipher-keep',
        payloadIv: 'iv',
        payloadAuthTag: 'tag',
        encryptionKeyVersion: 1,
      },
    ]);
    let reads = 0;
    db.findUnique = async () => {
      reads += 1;
      return reads === 1 ? null : db.rows[0] ?? null;
    };
    db.create = async () => {
      const error = new Error('exists');
      error.name = 'WorkspaceSettingExists';
      throw error;
    };
    const result = await putWorkspaceSetting(db, 'user-1', 'recent_excel_formats_v1', {
      revision: 0,
      requestId: 'loser',
      payload: [{ id: 'fmt', columnOrder: ['나중값'] }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(409);
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]?.payloadCiphertext).toBe('cipher-keep');
  });

  it('키 버전이 다르면 기존 행을 지우지 않고 복호화를 거절한다', async () => {
    const db = memoryDb([
      {
        key: 'logistics_product_column_code_maps_v1',
        revision: 2,
        lastRequestId: 'old',
        deletedAt: null,
        payloadHash: 'hash',
        payloadCiphertext: 'cipher',
        payloadIv: 'iv',
        payloadAuthTag: 'tag',
        encryptionKeyVersion: 99,
      },
    ]);
    await expect(listWorkspaceSettings(db, 'user-1')).rejects.toThrow(/unsupported-key-version/);
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]?.payloadCiphertext).toBe('cipher');
  });
});
