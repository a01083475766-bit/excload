import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  evaluateWorkspaceSyncConnection,
  WORKSPACE_SYNC_PRIMARY_DB,
  WORKSPACE_SYNC_TEST_PORT,
} from '../../../scripts/lib/workspace-sync-test-db-guard.mjs';

const session = vi.hoisted(() => ({ getServerSession: vi.fn() }));

vi.mock('next-auth', () => ({
  getServerSession: session.getServerSession,
}));

vi.mock('@/app/lib/auth', () => ({
  authOptions: {},
}));

type PrismaLike = {
  user: {
    upsert(args: unknown): Promise<{ id: string }>;
    findUnique(args: unknown): Promise<{ id: string } | null>;
  };
  userWorkspaceSetting: {
    findUnique(args: unknown): Promise<{
      payloadCiphertext: string | null;
      payloadIv: string | null;
      payloadAuthTag: string | null;
      encryptionKeyVersion: number;
      revision: number;
    } | null>;
    update(args: unknown): Promise<unknown>;
    count(args: unknown): Promise<number>;
    create(args: unknown): Promise<{ id: string }>;
    deleteMany(args: unknown): Promise<unknown>;
  };
  payment: {
    create(args: unknown): Promise<{ id: string }>;
    upsert(args: unknown): Promise<{ id: string }>;
    findUnique(args: unknown): Promise<{ id: string; userId: string | null; amount: number } | null>;
  };
  refundRequest: {
    create(args: unknown): Promise<{ id: string }>;
    findUnique(args: unknown): Promise<{ id: string; userId: string | null; status: string } | null>;
  };
  paymentCancellation: { create(args: unknown): Promise<unknown> };
  subscription: { create(args: unknown): Promise<unknown> };
  paymentAttempt: { create(args: unknown): Promise<unknown> };
  $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $disconnect(): Promise<void>;
};

type SettingDb = {
  findMany(args: { where: { userId: string } }): Promise<SettingRow[]>;
  findUnique(args: { where: { userId_key: { userId: string; key: string } } }): Promise<SettingRow | null>;
  create(args: { data: Record<string, unknown> }): Promise<SettingRow>;
  update(args: { where: { userId_key: { userId: string; key: string } }; data: Record<string, unknown> }): Promise<SettingRow>;
};

type SettingRow = {
  key: string;
  revision: number;
  lastRequestId: string | null;
  deletedAt: string | null;
  payloadHash: string | null;
  payloadCiphertext: string | null;
  payloadIv: string | null;
  payloadAuthTag: string | null;
  encryptionKeyVersion: number;
};

let prisma: PrismaLike;
let putSetting: (db: SettingDb, userId: string, key: string, input: { revision: number; requestId: string; payload: unknown }) => Promise<{ ok: boolean; status?: number; setting?: { payload: unknown; revision: number }; unchanged?: boolean }>;
let listSettings: (db: SettingDb, userId: string) => Promise<{ key: string; payload: unknown }[]>;
let decryptSetting: (payload: { ciphertext: string; iv: string; authTag: string }, aad: string) => string;
let encryptSetting: (plaintext: string, aad: string) => { iv: string };
let aadFor: (userId: string, key: string) => string;
let deleteSetting: (
  db: SettingDb,
  userId: string,
  key: string,
  input: { revision: number; requestId: string },
) => Promise<{ ok: boolean; status?: number; setting?: { revision: number; deletedAt: string | null } }>;
let hardDelete: (userId: string) => Promise<unknown>;
let userA = '';
let userB = '';
const originalKey = process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY;

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function template(marker: string) {
  return { courierType: marker, headers: [{ name: '상품명', index: 0 }] };
}

function formatList(marker: string) {
  return [{ id: `fmt-${marker}`, columnOrder: ['상품명'], displayName: marker }];
}

function toRow(row: {
  key: string;
  revision: number;
  lastRequestId: string | null;
  deletedAt: Date | null;
  payloadHash: string | null;
  payloadCiphertext: string | null;
  payloadIv: string | null;
  payloadAuthTag: string | null;
  encryptionKeyVersion: number;
}): SettingRow {
  return {
    key: row.key,
    revision: row.revision,
    lastRequestId: row.lastRequestId,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    payloadHash: row.payloadHash,
    payloadCiphertext: row.payloadCiphertext,
    payloadIv: row.payloadIv,
    payloadAuthTag: row.payloadAuthTag,
    encryptionKeyVersion: row.encryptionKeyVersion,
  };
}

let settingsDb: (() => SettingDb) | null = null;

function db(): SettingDb {
  if (!settingsDb) throw new Error('database adapter is not ready');
  return settingsDb();
}

describe('isolated workspace settings database', () => {
  beforeAll(async () => {
    const connection = evaluateWorkspaceSyncConnection(process.env as Record<string, string>, WORKSPACE_SYNC_PRIMARY_DB);
    if (!connection.ok) throw new Error('workspace sync connection safety check failed');
    const loaded = await import('@/app/lib/prisma');
    prisma = loaded.prisma as unknown as PrismaLike;
    const identity = await prisma.$queryRaw<{ database: string; port: number }[]>`
      SELECT current_database() AS database, inet_server_port() AS port
    `;
    if (identity[0]?.database !== WORKSPACE_SYNC_PRIMARY_DB || Number(identity[0]?.port) !== WORKSPACE_SYNC_TEST_PORT) {
      throw new Error('connected database identity did not match the isolated test database');
    }
    const service = await import('@/app/lib/workspace-settings/service');
    const crypto = await import('@/app/lib/workspace-settings/crypto');
    const deletion = await import('@/app/lib/delete-user-account');
    putSetting = service.putWorkspaceSetting as unknown as typeof putSetting;
    deleteSetting = service.deleteWorkspaceSetting as unknown as typeof deleteSetting;
    listSettings = service.listWorkspaceSettings as unknown as typeof listSettings;
    decryptSetting = crypto.decryptWorkspaceSetting;
    encryptSetting = crypto.encryptWorkspaceSetting;
    aadFor = crypto.workspaceSettingsAad;
    const store = await import('@/app/lib/workspace-settings/prisma-db');
    settingsDb = () => store.prismaWorkspaceSettingsDb() as unknown as SettingDb;
    hardDelete = deletion.hardDeleteUserAccountById;
    const a = await prisma.user.upsert({
      where: { email: 'ws-sync-a@localhost.invalid' },
      update: {},
      create: { email: 'ws-sync-a@localhost.invalid', name: '가상회원A', plan: 'FREE' },
    });
    const b = await prisma.user.upsert({
      where: { email: 'ws-sync-b@localhost.invalid' },
      update: {},
      create: { email: 'ws-sync-b@localhost.invalid', name: '가상회원B', plan: 'FREE' },
    });
    userA = a.id;
    userB = b.id;
  });

  afterAll(async () => {
    process.env.WORKSPACE_SETTINGS_SYNC_ENABLED = 'false';
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'false';
    if (originalKey) process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY = originalKey;
    await prisma?.$disconnect();
  });

  it('계정별로 등록정보를 암호화해 저장하고 서로의 값을 읽지 않는다', async () => {
    await prisma.userWorkspaceSetting.deleteMany({ where: { userId: { in: [userA, userB] } } });
    const samples = [
      ['recent_excel_formats_v1', formatList('WS-COURIER-A'), formatList('WS-COURIER-B')],
      ['macro_format_recent_excel_formats_v1', formatList('WS-MACRO-A'), formatList('WS-MACRO-B')],
      ['invoiceFileConvert_recent_excel_formats_v1', formatList('WS-INVOICE-A'), formatList('WS-INVOICE-B')],
      ['logistics_convert_recent_excel_formats_v1', formatList('WS-LOGISTICS-A'), formatList('WS-LOGISTICS-B')],
      ['logistics_product_column_code_maps_v1', { group: { code: 'WS-MAP-A' } }, { group: { code: 'WS-MAP-B' } }],
      ['logistics_simple_column_code_maps_v1', { group: { code: 'WS-SIMPLE-A' } }, { group: { code: 'WS-SIMPLE-B' } }],
    ] as const;
    for (const [key, payloadA, payloadB] of samples) {
      const savedA = await putSetting(db(), userA, key, { revision: 0, requestId: `a-${key}`, payload: payloadA });
      const savedB = await putSetting(db(), userB, key, { revision: 0, requestId: `b-${key}`, payload: payloadB });
      expect(savedA.ok).toBe(true);
      expect(savedB.ok).toBe(true);
    }
    const listedA = await listSettings(db(), userA);
    const listedB = await listSettings(db(), userB);
    expect(listedA.map((row) => row.key).sort()).toEqual(samples.map(([key]) => key).sort());
    expect(JSON.stringify(listedA)).toContain('WS-COURIER-A');
    expect(JSON.stringify(listedA)).not.toContain('WS-COURIER-B');
    expect(JSON.stringify(listedB)).toContain('WS-COURIER-B');
    expect(JSON.stringify(listedB)).not.toContain('WS-COURIER-A');

    const leaked = await prisma.$queryRaw<{ count: number }[]>`
      SELECT COUNT(*)::int AS count
      FROM "UserWorkspaceSetting"
      WHERE strpos("payloadCiphertext", 'WS-COURIER-A') > 0
         OR strpos(COALESCE("payloadIv", ''), 'WS-COURIER-A') > 0
         OR strpos(COALESCE("payloadAuthTag", ''), 'WS-COURIER-A') > 0
         OR strpos(COALESCE("payloadHash", ''), 'WS-COURIER-A') > 0
    `;
    expect(leaked[0]?.count).toBe(0);
  });

  it('암호 함수는 같은 값도 새 IV로 만들고, 서비스는 같은 값이면 기존 행을 다시 쓰지 않는다', async () => {
    const first = encryptSetting('{"courierType":"direct"}', aadFor(userA, 'recent_excel_formats_v1'));
    const second = encryptSetting('{"courierType":"direct"}', aadFor(userA, 'recent_excel_formats_v1'));
    expect(first.iv === second.iv).toBe(false);

    const before = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userA, key: 'recent_excel_formats_v1' } },
    });
    const again = await putSetting(db(), userA, 'recent_excel_formats_v1', {
      revision: before?.revision ?? 0,
      requestId: 'same-value',
      payload: formatList('WS-COURIER-A'),
    });
    expect(again.ok).toBe(true);
    expect(again.unchanged).toBe(true);
    const afterSame = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userA, key: 'recent_excel_formats_v1' } },
    });
    expect(digest(before?.payloadIv ?? '') === digest(afterSame?.payloadIv ?? '')).toBe(true);

    const changed = await putSetting(db(), userA, 'recent_excel_formats_v1', {
      revision: afterSame?.revision ?? 0,
      requestId: 'changed-value',
      payload: formatList('WS-COURIER-A2'),
    });
    expect(changed.ok).toBe(true);
    const afterChange = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userA, key: 'recent_excel_formats_v1' } },
    });
    expect(digest(afterSame?.payloadIv ?? '') === digest(afterChange?.payloadIv ?? '')).toBe(false);
    await putSetting(db(), userA, 'recent_excel_formats_v1', {
      revision: afterChange?.revision ?? 0,
      requestId: 'restore-a',
      payload: formatList('WS-COURIER-A'),
    });
  });

  it('다른 키, 다른 AAD, 변조, 키 없음, 버전 불일치는 기존 암호문을 유지한 채 실패한다', async () => {
    const row = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userA, key: 'logistics_product_column_code_maps_v1' } },
    });
    expect(row?.payloadCiphertext).toBeTruthy();
    const before = digest(row?.payloadCiphertext ?? '');
    const stored = {
      ciphertext: row?.payloadCiphertext ?? '',
      iv: row?.payloadIv ?? '',
      authTag: row?.payloadAuthTag ?? '',
    };
    let wrongKeyFailed = false;
    process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY = Buffer.alloc(32, 5).toString('base64');
    try {
      decryptSetting(stored, aadFor(userA, 'logistics_product_column_code_maps_v1'));
    } catch {
      wrongKeyFailed = true;
    }
    process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY = originalKey;
    expect(wrongKeyFailed).toBe(true);

    let wrongAadFailed = false;
    try {
      decryptSetting(stored, aadFor(userB, 'logistics_product_column_code_maps_v1'));
    } catch {
      wrongAadFailed = true;
    }
    expect(wrongAadFailed).toBe(true);

    const tampered = `${stored.ciphertext.slice(0, -1)}${stored.ciphertext.endsWith('A') ? 'B' : 'A'}`;
    let tamperFailed = false;
    try {
      decryptSetting({ ...stored, ciphertext: tampered }, aadFor(userA, 'logistics_product_column_code_maps_v1'));
    } catch {
      tamperFailed = true;
    }
    expect(tamperFailed).toBe(true);

    delete process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY;
    const missing = await putSetting(db(), userA, 'invoiceFileConvert_fixed_header_values_v1', {
      revision: 0,
      requestId: 'missing-key',
      payload: { 보내는사람: '없어야함' },
    });
    process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY = 'abcd';
    const invalid = await putSetting(db(), userA, 'invoiceFileConvert_fixed_header_values_v1', {
      revision: 0,
      requestId: 'invalid-key',
      payload: { 보내는사람: '없어야함' },
    });
    process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY = originalKey;
    expect(missing.ok).toBe(false);
    expect(missing.status).toBe(503);
    expect(invalid.ok).toBe(false);
    expect(invalid.status).toBe(503);
    expect(await prisma.userWorkspaceSetting.count({ where: { userId: userA, key: 'invoiceFileConvert_fixed_header_values_v1' } })).toBe(0);

    await prisma.userWorkspaceSetting.update({
      where: { userId_key: { userId: userA, key: 'logistics_product_column_code_maps_v1' } },
      data: { encryptionKeyVersion: 99 },
    });
    let versionFailed = false;
    try {
      await listSettings(db(), userA);
    } catch {
      versionFailed = true;
    }
    const during = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userA, key: 'logistics_product_column_code_maps_v1' } },
    });
    expect(versionFailed).toBe(true);
    expect(digest(during?.payloadCiphertext ?? '')).toBe(before);
    expect(during?.encryptionKeyVersion).toBe(99);
    await prisma.userWorkspaceSetting.update({
      where: { userId_key: { userId: userA, key: 'logistics_product_column_code_maps_v1' } },
      data: { encryptionKeyVersion: 1 },
    });
    const restored = await listSettings(db(), userA);
    expect(restored.some((item) => item.key === 'logistics_product_column_code_maps_v1')).toBe(true);
  });

  it('오래된 revision, 금지된 주문 데이터, 용량 초과는 저장하지 않는다', async () => {
    const current = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userA, key: 'recent_excel_formats_v1' } },
    });
    const before = digest(current?.payloadCiphertext ?? '');
    const stale = await putSetting(db(), userA, 'recent_excel_formats_v1', {
      revision: 0,
      requestId: 'stale-write',
      payload: formatList('WS-STALE'),
    });
    expect(stale.ok).toBe(false);
    expect(stale.status).toBe(409);
    const deniedKey = await putSetting(db(), userA, 'history-sessions', {
      revision: 0,
      requestId: 'denied-key',
      payload: { orders: [] },
    });
    expect(deniedKey.ok).toBe(false);
    const preview = await putSetting(db(), userA, 'recent_excel_formats_v1', {
      revision: current?.revision ?? 0,
      requestId: 'preview',
      payload: { previewRows: [{ name: 'row' }] },
    });
    const screenshot = await putSetting(db(), userA, 'recent_excel_formats_v1', {
      revision: current?.revision ?? 0,
      requestId: 'screenshot',
      payload: { screenshot: 'data:image/png;base64,aaaa' },
    });
    const phone = await putSetting(db(), userA, 'logistics_recent_mapping_formats_v1', {
      revision: 0,
      requestId: 'phone',
      payload: [{ id: 'bad', rows: [['상품명', '옵션명', '상품코드'], ['01012345678', '', 'P-1']] }],
    });
    const huge = await putSetting(db(), userA, 'logistics_recent_mapping_formats_v1', {
      revision: 0,
      requestId: 'huge',
      payload: { note: 'x'.repeat(600 * 1024) },
    });
    const deviceKey = await putSetting(db(), userA, 'onc_courier_template_v1', {
      revision: 0,
      requestId: 'device-key',
      payload: template('WS-DEVICE'),
    });
    const autoApply = await putSetting(db(), userA, 'logistics_column_auto_apply_v1', {
      revision: 0,
      requestId: 'auto-apply-device',
      payload: { 상품코드: { enabled: true, kind: 'product' } },
    });
    expect(preview.ok).toBe(false);
    expect(screenshot.ok).toBe(false);
    expect(phone.ok).toBe(false);
    expect(huge.status).toBe(413);
    expect(deviceKey.ok).toBe(false);
    expect(deviceKey.status).toBe(400);
    expect(autoApply.ok).toBe(false);
    expect(autoApply.status).toBe(400);
    expect(await prisma.userWorkspaceSetting.count({ where: { key: 'logistics_recent_mapping_formats_v1', userId: userA } })).toBe(0);
    expect(await prisma.userWorkspaceSetting.count({ where: { key: 'onc_courier_template_v1', userId: userA } })).toBe(0);
    const after = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userA, key: 'recent_excel_formats_v1' } },
    });
    expect(digest(after?.payloadCiphertext ?? '')).toBe(before);
  });

  it('같은 revision의 동시 저장은 하나만 성공하고 나머지는 409이다', async () => {
    for (let round = 0; round < 12; round += 1) {
      await prisma.userWorkspaceSetting.deleteMany({
        where: { userId: userA, key: 'logistics_simple_column_code_maps_v1' },
      });
      const [left, right] = await Promise.all([
        putSetting(db(), userA, 'logistics_simple_column_code_maps_v1', {
          revision: 0,
          requestId: `create-${round}-left`,
          payload: { group: { code: `L${round}` } },
        }),
        putSetting(db(), userA, 'logistics_simple_column_code_maps_v1', {
          revision: 0,
          requestId: `create-${round}-right`,
          payload: { group: { code: `R${round}` } },
        }),
      ]);
      const outcomes = [left, right];
      expect(outcomes.filter((item) => item.ok)).toHaveLength(1);
      expect(outcomes.filter((item) => !item.ok && item.status === 409)).toHaveLength(1);
      const row = await prisma.userWorkspaceSetting.findUnique({
        where: { userId_key: { userId: userA, key: 'logistics_simple_column_code_maps_v1' } },
      });
      expect(row?.revision).toBe(1);
      const listed = await listSettings(db(), userA);
      const text = JSON.stringify(listed.find((item) => item.key === 'logistics_simple_column_code_maps_v1')?.payload);
      expect(text.includes(`L${round}`) !== text.includes(`R${round}`)).toBe(true);

      const current = row?.revision ?? 0;
      const [editLeft, editRight] = await Promise.all([
        putSetting(db(), userA, 'logistics_simple_column_code_maps_v1', {
          revision: current,
          requestId: `edit-${round}-left`,
          payload: { group: { code: `EL${round}` } },
        }),
        putSetting(db(), userA, 'logistics_simple_column_code_maps_v1', {
          revision: current,
          requestId: `edit-${round}-right`,
          payload: { group: { code: `ER${round}` } },
        }),
      ]);
      const edits = [editLeft, editRight];
      expect(edits.filter((item) => item.ok)).toHaveLength(1);
      expect(edits.filter((item) => !item.ok && item.status === 409)).toHaveLength(1);
      const edited = await prisma.userWorkspaceSetting.findUnique({
        where: { userId_key: { userId: userA, key: 'logistics_simple_column_code_maps_v1' } },
      });
      expect(edited?.revision).toBe(2);
      const editedText = JSON.stringify(
        (await listSettings(db(), userA)).find((item) => item.key === 'logistics_simple_column_code_maps_v1')?.payload,
      );
      expect(editedText.includes(`EL${round}`) !== editedText.includes(`ER${round}`)).toBe(true);
    }
  });

  it('같은 requestId에 다른 본문이 오면 성공으로 돌려주지 않는다', async () => {
    await prisma.userWorkspaceSetting.deleteMany({
      where: { userId: userA, key: 'macro_format_recent_excel_formats_v1' },
    });
    const [left, right] = await Promise.all([
      putSetting(db(), userA, 'macro_format_recent_excel_formats_v1', {
        revision: 0,
        requestId: 'same-request',
        payload: formatList('첫번째'),
      }),
      putSetting(db(), userA, 'macro_format_recent_excel_formats_v1', {
        revision: 0,
        requestId: 'same-request',
        payload: formatList('두번째'),
      }),
    ]);
    const outcomes = [left, right];
    expect(outcomes.filter((item) => item.ok)).toHaveLength(1);
    expect(outcomes.filter((item) => !item.ok && item.status === 409)).toHaveLength(1);
    const row = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userA, key: 'macro_format_recent_excel_formats_v1' } },
    });
    expect(row?.revision).toBe(1);
    const stored = (await listSettings(db(), userA)).find((item) => item.key === 'macro_format_recent_excel_formats_v1')?.payload;
    const replay = await putSetting(db(), userA, 'macro_format_recent_excel_formats_v1', {
      revision: 0,
      requestId: 'same-request',
      payload: stored,
    });
    expect(replay.ok).toBe(true);
    const afterReplay = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userA, key: 'macro_format_recent_excel_formats_v1' } },
    });
    expect(afterReplay?.revision).toBe(1);
    expect(digest(afterReplay?.payloadCiphertext ?? '')).toBe(digest(row?.payloadCiphertext ?? ''));
  });

  it('수정과 삭제가 동시에 들어오면 하나만 반영된다', async () => {
    await prisma.userWorkspaceSetting.deleteMany({
      where: { userId: userA, key: 'logistics_simple_column_code_maps_v1' },
    });
    const created = await putSetting(db(), userA, 'logistics_simple_column_code_maps_v1', {
      revision: 0,
      requestId: 'map-base',
      payload: { 상품코드: { 사과: 'A' } },
    });
    expect(created.ok).toBe(true);
    const [edited, removed] = await Promise.all([
      putSetting(db(), userA, 'logistics_simple_column_code_maps_v1', {
        revision: 1,
        requestId: 'map-edit',
        payload: { 상품코드: { 사과: 'B' } },
      }),
      deleteSetting(db(), userA, 'logistics_simple_column_code_maps_v1', {
        revision: 1,
        requestId: 'map-delete',
      }),
    ]);
    const outcomes = [edited, removed];
    expect(outcomes.filter((item) => item.ok)).toHaveLength(1);
    expect(outcomes.filter((item) => !item.ok && item.status === 409)).toHaveLength(1);
    const row = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userA, key: 'logistics_simple_column_code_maps_v1' } },
    });
    expect(row?.revision).toBe(2);
  });

  it('기존 자동 적용 암호문은 내려주지 않고 행도 지우지 않는다', async () => {
    await prisma.userWorkspaceSetting.deleteMany({
      where: { userId: userA, key: 'logistics_column_auto_apply_v1' },
    });
    await prisma.userWorkspaceSetting.create({
      data: {
        userId: userA,
        key: 'logistics_column_auto_apply_v1',
        payloadCiphertext: 'legacy-auto-apply-cipher',
        payloadIv: 'legacy-iv',
        payloadAuthTag: 'legacy-tag',
        encryptionKeyVersion: 1,
        revision: 7,
      },
    });
    const listed = await listSettings(db(), userA);
    expect(listed.some((row) => row.key === 'logistics_column_auto_apply_v1')).toBe(false);
    const denied = await putSetting(db(), userA, 'logistics_column_auto_apply_v1', {
      revision: 7,
      requestId: 'legacy-auto-apply',
      payload: { 상품코드: { enabled: true, kind: 'product' } },
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.status).toBe(400);
    const row = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userA, key: 'logistics_column_auto_apply_v1' } },
    });
    expect(row?.payloadCiphertext).toBe('legacy-auto-apply-cipher');
    expect(row?.revision).toBe(7);
    await prisma.userWorkspaceSetting.deleteMany({
      where: { userId: userA, key: 'logistics_column_auto_apply_v1' },
    });
  });

  it('다른 계정과 다른 설정 키의 동시 저장은 서로 막지 않는다', async () => {
    await prisma.userWorkspaceSetting.deleteMany({
      where: {
        userId: { in: [userA, userB] },
        key: { in: ['logistics_simple_column_code_maps_v1', 'logistics_recent_mapping_formats_v1'] },
      },
    });
    const [accountA, accountB, keyA, keyB] = await Promise.all([
      putSetting(db(), userA, 'logistics_recent_mapping_formats_v1', {
        revision: 0,
        requestId: 'account-a',
        payload: [{ id: 'map-a', rows: [['상품명', '옵션명', '상품코드'], ['사과', '', 'A']] }],
      }),
      putSetting(db(), userB, 'logistics_recent_mapping_formats_v1', {
        revision: 0,
        requestId: 'account-b',
        payload: [{ id: 'map-b', rows: [['상품명', '옵션명', '상품코드'], ['배', '', 'B']] }],
      }),
      putSetting(db(), userA, 'logistics_simple_column_code_maps_v1', {
        revision: 0,
        requestId: 'key-a',
        payload: { group: { code: 'A' } },
      }),
      putSetting(db(), userB, 'logistics_simple_column_code_maps_v1', {
        revision: 0,
        requestId: 'key-b',
        payload: { group: { code: 'B' } },
      }),
    ]);
    expect([accountA, accountB, keyA, keyB].every((item) => item.ok)).toBe(true);
  });

  it('API는 세션 계정만 저장하고 비로그인, 스위치 꺼짐, 다른 계정 본문을 거절한다', async () => {
    process.env.WORKSPACE_SETTINGS_SYNC_ENABLED = 'false';
    const { GET } = await import('@/app/api/user/workspace-settings/route');
    const { PUT } = await import('@/app/api/user/workspace-settings/[key]/route');
    const disabled = await GET();
    expect(disabled.status).toBe(404);

    process.env.WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    process.env.EXCLOAD_SYNC_AUDIENCE = 'all';
    session.getServerSession.mockResolvedValue(null);
    const anonymous = await GET();
    expect(anonymous.status).toBe(401);

    session.getServerSession.mockResolvedValue({ user: { email: 'ws-sync-a@localhost.invalid' } });
    const before = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userB, key: 'recent_excel_formats_v1' } },
    });
    const response = await PUT(
      new Request('http://127.0.0.1/api/user/workspace-settings/recent_excel_formats_v1', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          revision: (await prisma.userWorkspaceSetting.findUnique({
            where: { userId_key: { userId: userA, key: 'recent_excel_formats_v1' } },
          }))?.revision,
          requestId: 'api-spoof',
          userId: userB,
          payload: formatList('WS-API-A'),
        }),
      }),
      { params: Promise.resolve({ key: 'recent_excel_formats_v1' }) },
    );
    expect(response.status).toBe(200);
    const storedB = await prisma.userWorkspaceSetting.findUnique({
      where: { userId_key: { userId: userB, key: 'recent_excel_formats_v1' } },
    });
    expect(digest(storedB?.payloadCiphertext ?? '')).toBe(digest(before?.payloadCiphertext ?? ''));
    const listed = await GET();
    const body = (await listed.json()) as { settings: { key: string; payload: unknown }[] };
    expect(JSON.stringify(body.settings.find((item) => item.key === 'recent_excel_formats_v1')?.payload)).toContain('WS-API-A');
    session.getServerSession.mockResolvedValue({ user: { email: 'ws-sync-b@localhost.invalid' } });
    const other = (await (await GET()).json()) as { settings: { payload: unknown }[] };
    expect(JSON.stringify(other.settings)).not.toContain('WS-API-A');

    const denied = await PUT(
      new Request('http://127.0.0.1/api/user/workspace-settings/order-rows', {
        method: 'PUT',
        body: JSON.stringify({ revision: 0, requestId: 'rows', payload: [] }),
      }),
      { params: Promise.resolve({ key: 'order-rows' }) },
    );
    expect(denied.status).toBe(400);
    process.env.WORKSPACE_SETTINGS_SYNC_ENABLED = 'false';
    delete process.env.EXCLOAD_SYNC_AUDIENCE;
  });

  it('회원 탈퇴는 등록정보를 지우고 결제·환불 원장과 다른 회원의 등록정보는 남긴다', async () => {
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.TOSS_SECRET_KEY;
    delete process.env.TOSS_SECRET_KEY_TEST;
    const email = `ws-delete-${Date.now()}@localhost.invalid`;
    const other = await prisma.user.upsert({
      where: { email: 'ws-delete-other@localhost.invalid' },
      update: {},
      create: { email: 'ws-delete-other@localhost.invalid', name: '다른회원', plan: 'FREE' },
    });
    await prisma.userWorkspaceSetting.deleteMany({
      where: { userId: other.id, key: 'recent_excel_formats_v1' },
    });
    const kept = await putSetting(db(), other.id, 'recent_excel_formats_v1', {
      revision: 0,
      requestId: 'keep-other',
      payload: formatList('WS-KEEP-OTHER'),
    });
    expect(kept.ok).toBe(true);
    expect(kept.ok).toBe(true);
    const user = await (prisma.user as unknown as { create(args: unknown): Promise<{ id: string }> }).create({
      data: {
        email,
        name: '탈퇴가상',
        emailVerified: new Date(),
        plan: 'YEARLY',
        points: 100000,
        subscriptionStatus: 'canceled',
        cancelAtPeriodEnd: true,
      },
    });
    const saved = await putSetting(db(), user.id, 'recent_excel_formats_v1', {
      revision: 0,
      requestId: 'delete-me',
      payload: formatList('WS-DELETE-ME'),
    });
    expect(saved.ok).toBe(true);
    const payment = await prisma.payment.create({
      data: {
        userId: user.id,
        email,
        plan: 'YEARLY',
        amount: 40000,
        paymentProvider: 'TOSS',
        tossOrderId: `ws-delete-${user.id}`,
        tossPaymentKey: 'virtual_delete_payment',
      },
    });
    const refund = await prisma.refundRequest.create({
      data: {
        userId: user.id,
        paymentId: payment.id,
        type: 'REFUND',
        status: 'COMPLETED',
        customerReason: '보존 확인용 사유',
        bankName: '테스트은행',
        accountNumber: '110-222-333444',
        accountHolder: '탈퇴가상',
        processedAt: new Date('2026-12-10T12:00:00.000Z'),
      },
    });
    await prisma.paymentCancellation.create({
      data: {
        paymentId: payment.id,
        userId: user.id,
        refundRequestId: refund.id,
        provider: 'TOSS',
        cancelAmount: 10000,
        idempotencyKey: `ws-delete-cancel-${user.id}`,
        status: 'SUCCEEDED',
        balanceAmount: 30000,
      },
    });
    await prisma.subscription.create({
      data: {
        userId: user.id,
        stripeCustomerId: `cus_virtual_${user.id}`,
        stripeSubscriptionId: `sub_virtual_${user.id}`,
        status: 'canceled',
        paymentProvider: 'TOSS',
      },
    });
    await prisma.paymentAttempt.create({
      data: {
        userId: user.id,
        attemptType: 'CARD_REGISTER',
        status: 'SUCCEEDED',
        orderId: `ws-delete-attempt-${user.id}`,
      },
    });
    const { randomUUID } = await import('node:crypto');
    const { mutateOrderWorkspace } = await import('@/app/lib/order-workspace/service');
    const { prismaOrderWorkspaceStore } = await import('@/app/lib/order-workspace/prisma-db');
    const orderStore = prismaOrderWorkspaceStore();
    const withdrawnRowId = randomUUID();
    const keptRowId = randomUUID();
    await mutateOrderWorkspace(orderStore, user.id, {
      kind: 'courier',
      requestId: `withdraw-${randomUUID()}`,
      operation: 'append',
      rows: [{ rowId: withdrawnRowId, standardRow: { 받는사람: '탈퇴행' }, customColumns: [] }],
    });
    await mutateOrderWorkspace(orderStore, other.id, {
      kind: 'courier',
      requestId: `keep-${randomUUID()}`,
      operation: 'append',
      rows: [{ rowId: keptRowId, standardRow: { 받는사람: '유지행' }, customColumns: [] }],
    });
    const otherOrderId = `ws-other-${other.id}`;
    const otherPayment = await prisma.payment.upsert({
      where: { tossOrderId: otherOrderId },
      update: { userId: other.id, amount: 1234 },
      create: {
        userId: other.id,
        email: 'ws-delete-other@localhost.invalid',
        plan: 'FREE',
        amount: 1234,
        paymentProvider: 'TOSS',
        tossOrderId: otherOrderId,
        tossPaymentKey: 'virtual_other_payment',
      },
    });

    await hardDelete(user.id);

    expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull();
    expect(await prisma.userWorkspaceSetting.count({ where: { userId: user.id } })).toBe(0);
    const withdrawnOrders = await prisma.$queryRaw<{ count: number }[]>`
      SELECT COUNT(*)::int AS count FROM "UserOrderRow" WHERE id = ${withdrawnRowId}
    `;
    const keptOrders = await prisma.$queryRaw<{ count: number }[]>`
      SELECT COUNT(*)::int AS count FROM "UserOrderRow" WHERE id = ${keptRowId}
    `;
    expect(Number(withdrawnOrders[0]?.count ?? 0)).toBe(0);
    expect(Number(keptOrders[0]?.count ?? 1)).toBe(1);
    const keptPayment = await prisma.payment.findUnique({ where: { id: payment.id } });
    expect(keptPayment).toMatchObject({ userId: null, amount: 40000 });
    const keptRefund = await prisma.refundRequest.findUnique({ where: { id: refund.id } });
    expect(keptRefund).toMatchObject({ userId: null, status: 'COMPLETED' });
    const otherStill = await prisma.payment.findUnique({ where: { id: otherPayment.id } });
    expect(otherStill).toMatchObject({ userId: other.id, amount: 1234 });
    const otherSettings = await listSettings(db(), other.id);
    expect(JSON.stringify(otherSettings)).toContain('WS-KEEP-OTHER');
  });
});
