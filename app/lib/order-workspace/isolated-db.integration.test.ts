import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  evaluateWorkspaceSyncConnection,
  WORKSPACE_SYNC_PRIMARY_DB,
  WORKSPACE_SYNC_TEST_PORT,
} from '../../../scripts/lib/workspace-sync-test-db-guard.mjs';

const session = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock('next-auth', () => ({ getServerSession: session.getServerSession }));
vi.mock('@/app/lib/auth', () => ({ authOptions: {} }));

describe('isolated order workspace', () => {
  let prisma: {
    user: {
      upsert(args: unknown): Promise<{ id: string }>;
    };
    userOrderRow: {
      findUnique(args: unknown): Promise<{ rowCiphertext: string | null; expiresAt: Date } | null>;
      update(args: unknown): Promise<unknown>;
    };
    $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
    $disconnect(): Promise<void>;
  };

  beforeAll(async () => {
    const connection = evaluateWorkspaceSyncConnection(
      process.env as Record<string, string>,
      WORKSPACE_SYNC_PRIMARY_DB,
    );
    if (!connection.ok) throw new Error('workspace sync connection safety check failed');
    const loaded = await import('@/app/lib/prisma');
    prisma = loaded.prisma as unknown as typeof prisma;
    const identity = await prisma.$queryRaw<{ database: string; port: number }[]>`
      SELECT current_database() AS database, inet_server_port() AS port
    `;
    expect(identity[0]?.database).toBe(WORKSPACE_SYNC_PRIMARY_DB);
    expect(Number(identity[0]?.port)).toBe(WORKSPACE_SYNC_TEST_PORT);
    process.env.ORDER_WORKSPACE_SYNC_ENABLED = 'true';
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('행을 누적하고 재전송·다른 계정·만료 조회에서 주문을 지키거나 지운다', async () => {
    const { mutateOrderWorkspace, listOrderWorkspace, purgeExpiredOrderRows } = await import(
      '@/app/lib/order-workspace/service'
    );
    const { prismaOrderWorkspaceStore } = await import('@/app/lib/order-workspace/prisma-db');
    const store = prismaOrderWorkspaceStore();
    const email = `order-ws-${Date.now()}@localhost.invalid`;
    const user = await prisma.user.upsert({
      where: { email },
      update: {},
      create: { email, name: '주문동기화', plan: 'FREE' },
    });
    const other = await prisma.user.upsert({
      where: { email: 'order-ws-other@localhost.invalid' },
      update: {},
      create: { email: 'order-ws-other@localhost.invalid', name: '다른주문', plan: 'FREE' },
    });
    const firstIds = Array.from({ length: 5 }, () => randomUUID());
    const secondIds = Array.from({ length: 3 }, () => randomUUID());
    const first = await mutateOrderWorkspace(store, user.id, {
      kind: 'courier',
      requestId: `batch-${randomUUID()}`,
      operation: 'append',
      rows: firstIds.map((rowId, index) => ({
        rowId,
        standardRow: { 받는사람: `김${index}`, 수량: String(index + 1) },
        customColumns: [{ sourceKey: 'file\u001f메모', header: '메모', value: `값${index}` }],
      })),
    });
    expect(first.rows).toHaveLength(5);
    await mutateOrderWorkspace(store, user.id, {
      kind: 'courier',
      requestId: `batch-more-${randomUUID()}`,
      operation: 'append',
      rows: secondIds.map((rowId, index) => ({
        rowId,
        standardRow: { 받는사람: `이${index}` },
        customColumns: [],
      })),
    });
    const replayBody = {
      kind: 'courier' as const,
      requestId: 'same-request-0001',
      operation: 'append' as const,
      rows: [{ rowId: randomUUID(), standardRow: { 받는사람: '한번' }, customColumns: [] }],
    };
    const replayFirst = await mutateOrderWorkspace(store, user.id, replayBody);
    const replayAgain = await mutateOrderWorkspace(store, user.id, replayBody);
    expect(replayAgain.replayed).toBe(true);
    expect(replayAgain.rows[0]?.rowId).toBe(replayFirst.rows[0]?.rowId);
    const listed = await listOrderWorkspace(store, user.id, 'courier', null);
    expect(listed.rows.filter((row) => !row.deleted).length).toBe(9);
    expect(listed.rows.some((row) => row.customColumns.some((cell) => cell.value.startsWith('값')))).toBe(true);
    const stored = await prisma.userOrderRow.findUnique({
      where: { id: firstIds[0] },
      select: { rowCiphertext: true, expiresAt: true },
    });
    expect(stored?.rowCiphertext ?? '').not.toContain('김0');
    const expiresBefore = stored?.expiresAt?.toISOString();
    await listOrderWorkspace(store, user.id, 'courier', listed.cursor);
    const expiresAfter = (
      await prisma.userOrderRow.findUnique({ where: { id: firstIds[0] }, select: { expiresAt: true } })
    )?.expiresAt.toISOString();
    expect(expiresAfter).toBe(expiresBefore);
    const hidden = await listOrderWorkspace(store, other.id, 'courier', null);
    expect(hidden.rows.some((row) => firstIds.some((id) => id === row.rowId))).toBe(false);
    await prisma.userOrderRow.update({
      where: { id: firstIds[0] },
      data: { expiresAt: new Date('2020-01-01T00:00:00.000Z') },
    });
    const purged = await purgeExpiredOrderRows(store, new Date('2026-12-15T00:00:00.000Z'));
    expect(purged.tombstoned).toBeGreaterThanOrEqual(1);
    const afterPurge = await listOrderWorkspace(store, user.id, 'courier', null);
    expect(afterPurge.rows.some((row) => row.rowId === firstIds[0] && !row.deleted)).toBe(false);
  });

  it('공통 다운로드는 한 번만 차감하고 완료 주문은 다시 만들지 않는다', async () => {
    const { mutateOrderWorkspace, listOrderWorkspace, purgeExpiredOrderRows, OrderWorkspaceConflictError } =
      await import('@/app/lib/order-workspace/service');
    const { OrderExportPaymentError } = await import('@/app/lib/order-workspace/export-service');
    const { prismaOrderWorkspaceStore } = await import('@/app/lib/order-workspace/prisma-db');
    const { commitCourierExportForUser } = await import('@/app/lib/order-workspace/prisma-export');
    const { hardDeleteUserAccountById } = await import('@/app/lib/delete-user-account');
    const store = prismaOrderWorkspaceStore();
    const db = prisma as unknown as {
      user: {
        upsert(args: unknown): Promise<{ id: string }>;
        update(args: unknown): Promise<unknown>;
        findUnique(args: unknown): Promise<{ points: number } | null>;
      };
      userOrderExport: { count(args: unknown): Promise<number>; findFirst(args: unknown): Promise<{ id: string; snapshotCiphertext: string; expiresAt: Date } | null> };
      userOrderDisposition: { count(args: unknown): Promise<number> };
      userOrderRow: { findUnique(args: unknown): Promise<{ deletedAt: Date | null } | null> };
      payment: { create(args: unknown): Promise<{ id: string }>; findUnique(args: unknown): Promise<{ id: string; amount: number } | null> };
      pointHistory: { count(args: unknown): Promise<number> };
    };
    const email = `order-export-${Date.now()}@localhost.invalid`;
    const user = await db.user.upsert({
      where: { email },
      update: { points: 5000, plan: 'FREE' },
      create: { email, name: '다운로드', plan: 'FREE', points: 5000 },
    });
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    await mutateOrderWorkspace(store, user.id, {
      kind: 'courier',
      requestId: `export-seed-${randomUUID()}`,
      operation: 'append',
      rows: [
        { rowId: ids[0], standardRow: { 받는사람: '김하나', 받는사람주소1: '서울1', 상품명: '사과', 수량: '2' }, customColumns: [] },
        { rowId: ids[1], standardRow: { 받는사람: '박둘', 받는사람주소1: '부산2', 상품명: '사과', 수량: '2' }, customColumns: [] },
        { rowId: ids[2], standardRow: { 받는사람: '추가', 상품명: '배', 수량: '1' }, customColumns: [] },
      ],
    });
    const exportBody = {
      requestId: `export-${randomUUID()}`,
      fileName: 'shared.xlsx',
      templateLabel: 'CJ',
      courierHeaders: ['수취인', '주소', '상품', '수량', '배송요청', '보내는분성명'],
      mappedBaseHeaders: ['받는사람', '받는사람주소1', '상품명', '수량', '배송메시지', '보내는사람'],
      fixedInput: { 보내는분성명: '엑클상점' },
      rows: [
        { rowId: ids[0]!, expectedRevision: 1 },
        { rowId: ids[1]!, expectedRevision: 1 },
      ],
      outputOverrides: {},
    };
    const raceBody = { ...exportBody, requestId: `export-race-${randomUUID()}` };
    const parallel = await Promise.allSettled([
      commitCourierExportForUser(user.id, exportBody),
      commitCourierExportForUser(user.id, raceBody),
    ]);
    const fulfilled = parallel.filter((item) => item.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);
    const points = await db.user.findUnique({ where: { id: user.id }, select: { points: true } });
    expect(points?.points).toBe(4000);
    const winningBody = parallel[0]?.status === 'fulfilled' ? exportBody : raceBody;
    const replay = await commitCourierExportForUser(user.id, winningBody);
    expect(replay.replayed).toBe(true);
    expect(replay.snapshot.rows.map((row) => row[0])).toEqual(['김하나', '박둘']);
    expect((await db.user.findUnique({ where: { id: user.id }, select: { points: true } }))?.points).toBe(4000);
    expect(await db.userOrderExport.count({ where: { userId: user.id } })).toBe(1);
    const storedExport = await db.userOrderExport.findFirst({
      where: { userId: user.id },
      select: { id: true, snapshotCiphertext: true, expiresAt: true },
    });
    expect(storedExport?.snapshotCiphertext ?? '').not.toContain('김하나');
    await expect(
      mutateOrderWorkspace(store, user.id, {
        kind: 'courier',
        requestId: `revive-${randomUUID()}`,
        operation: 'append',
        rows: [{ rowId: ids[0]!, standardRow: { 받는사람: '되살아남', 상품명: '사과', 수량: '2' }, customColumns: [] }],
      }),
    ).rejects.toBeInstanceOf(OrderWorkspaceConflictError);
    const remaining = await listOrderWorkspace(store, user.id, 'courier', null);
    expect(remaining.rows.filter((row) => !row.deleted).map((row) => row.rowId)).toEqual([ids[2]]);

    const poorEmail = `order-export-poor-${Date.now()}@localhost.invalid`;
    const poor = await db.user.upsert({
      where: { email: poorEmail },
      update: { points: 0, plan: 'FREE' },
      create: { email: poorEmail, name: '부족', plan: 'FREE', points: 0 },
    });
    const poorRow = randomUUID();
    await mutateOrderWorkspace(store, poor.id, {
      kind: 'courier',
      requestId: `poor-seed-${randomUUID()}`,
      operation: 'append',
      rows: [{ rowId: poorRow, standardRow: { 받는사람: '유지', 상품명: '감', 수량: '1' }, customColumns: [] }],
    });
    await expect(
      commitCourierExportForUser(poor.id, {
        ...exportBody,
        requestId: `poor-export-${randomUUID()}`,
        rows: [{ rowId: poorRow, expectedRevision: 1 }],
      }),
    ).rejects.toBeInstanceOf(OrderExportPaymentError);
    expect((await db.userOrderRow.findUnique({ where: { id: poorRow }, select: { deletedAt: true } }))?.deletedAt).toBeNull();
    expect(await db.pointHistory.count({ where: { userId: poor.id, reason: 'DOWNLOAD_FILE' } })).toBe(0);

    const left = randomUUID();
    const right = randomUUID();
    await Promise.all([
      mutateOrderWorkspace(store, user.id, {
        kind: 'courier',
        requestId: `cursor-left-${randomUUID()}`,
        operation: 'append',
        rows: [{ rowId: left, standardRow: { 받는사람: '왼쪽', 상품명: '귤', 수량: '1' }, customColumns: [] }],
      }),
      mutateOrderWorkspace(store, user.id, {
        kind: 'courier',
        requestId: `cursor-right-${randomUUID()}`,
        operation: 'append',
        rows: [{ rowId: right, standardRow: { 받는사람: '오른쪽', 상품명: '귤', 수량: '1' }, customColumns: [] }],
      }),
    ]);
    const both = await listOrderWorkspace(store, user.id, 'courier', null);
    expect(both.rows.filter((row) => !row.deleted).map((row) => row.rowId).sort()).toEqual([ids[2], left, right].sort());

    if (storedExport) {
      const { prisma: raw } = await import('@/app/lib/prisma');
      await raw.userOrderExport.update({
        where: { id: storedExport.id },
        data: { expiresAt: new Date('2020-01-01T00:00:00.000Z') },
      });
      await purgeExpiredOrderRows(store, new Date('2026-12-15T00:00:00.000Z'));
      expect(await db.userOrderExport.count({ where: { id: storedExport.id } })).toBe(0);
      expect(await db.userOrderDisposition.count({ where: { rowId: ids[0] } })).toBe(1);
    }

    const payment = await db.payment.create({
      data: {
        userId: user.id,
        email,
        plan: 'FREE',
        amount: 1000,
        paymentProvider: 'TOSS',
        tossOrderId: `export-ledger-${user.id}`,
        tossPaymentKey: 'toss_export_ledger_key',
      },
    });
    await hardDeleteUserAccountById(user.id);
    expect(await db.userOrderExport.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.userOrderDisposition.count({ where: { userId: user.id } })).toBe(0);
    const kept = await db.payment.findUnique({ where: { id: payment.id }, select: { id: true, amount: true } });
    expect(kept).toEqual({ id: payment.id, amount: 1000 });
    await hardDeleteUserAccountById(poor.id).catch(() => undefined);
  });

  it('다운로드 도중 추가된 주문은 파일에 섞이지 않고 잔액은 0 아래로 내려가지 않는다', async () => {
    const { mutateOrderWorkspace, listOrderWorkspace } = await import('@/app/lib/order-workspace/service');
    const { commitCourierExportForUser } = await import('@/app/lib/order-workspace/prisma-export');
    const { prismaOrderWorkspaceStore } = await import('@/app/lib/order-workspace/prisma-db');
    const { prisma: raw } = await import('@/app/lib/prisma');
    const store = prismaOrderWorkspaceStore();
    const stamp = Date.now();
    const email = `order-clean15-${stamp}@localhost.invalid`;
    const user = await raw.user.upsert({
      where: { email },
      update: { points: 5000, plan: 'FREE', nextPointDate: new Date('2027-06-01T00:00:00.000Z') },
      create: { email, name: '열다섯', plan: 'FREE', points: 5000, nextPointDate: new Date('2027-06-01T00:00:00.000Z') },
    });
    const ids = Array.from({ length: 15 }, () => randomUUID());
    await mutateOrderWorkspace(store, user.id, {
      kind: 'courier',
      requestId: `clean15-${randomUUID()}`,
      operation: 'append',
      rows: ids.map((rowId, index) => ({
        rowId,
        standardRow: { 받는사람: `열${index}`, 받는사람주소1: '서울', 상품명: '사과', 수량: '1' },
        customColumns: [],
      })),
    });
    const extra = Array.from({ length: 3 }, () => randomUUID());
    const exportBody = {
      requestId: `clean15-export-${randomUUID()}`,
      fileName: 'clean15.xlsx',
      templateLabel: 'CJ',
      courierHeaders: ['수취인', '주소', '상품', '수량', '배송요청', '보내는분성명'],
      mappedBaseHeaders: ['받는사람', '받는사람주소1', '상품명', '수량', '배송메시지', '보내는사람'],
      fixedInput: { 보내는분성명: '고정발송' },
      rows: ids.map((rowId) => ({ rowId, expectedRevision: 1 })),
      outputOverrides: {},
    };
    const [exported] = await Promise.all([
      commitCourierExportForUser(user.id, exportBody),
      mutateOrderWorkspace(store, user.id, {
        kind: 'courier',
        requestId: `clean15-extra-${randomUUID()}`,
        operation: 'append',
        rows: extra.map((rowId, index) => ({
          rowId,
          standardRow: { 받는사람: `추가${index}`, 상품명: '배', 수량: '1' },
          customColumns: [],
        })),
      }),
    ]);
    expect(exported.orderCount).toBe(15);
    expect(exported.snapshot.rows).toHaveLength(15);
    expect(exported.snapshot.rows.some((row) => row.join(' ').includes('추가'))).toBe(false);
    expect(exported.pointsCharged).toBe(1000);
    const replay = await commitCourierExportForUser(user.id, exportBody);
    expect(replay.replayed).toBe(true);
    expect(replay.snapshot.rows).toHaveLength(15);
    expect((await raw.user.findUnique({ where: { id: user.id }, select: { points: true } }))?.points).toBe(4000);
    const left = await listOrderWorkspace(store, user.id, 'courier', null);
    expect(left.rows.filter((row) => !row.deleted).map((row) => row.rowId).sort()).toEqual([...extra].sort());
    const expiry = await raw.userOrderExport.findFirst({
      where: { id: exported.exportId },
      select: { expiresAt: true },
    });
    await raw.userOrderExport.findFirst({
      where: { id: exported.exportId, userId: user.id, expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    const expiryAfter = await raw.userOrderExport.findFirst({
      where: { id: exported.exportId },
      select: { expiresAt: true },
    });
    expect(expiryAfter?.expiresAt.toISOString()).toBe(expiry?.expiresAt.toISOString());

    const pro = await raw.user.upsert({
      where: { email: `order-pro-${stamp}@localhost.invalid` },
      update: { points: 3000, plan: 'PRO', nextPointDate: new Date('2027-06-01T00:00:00.000Z') },
      create: { email: `order-pro-${stamp}@localhost.invalid`, name: '프로', plan: 'PRO', points: 3000, nextPointDate: new Date('2027-06-01T00:00:00.000Z') },
    });
    const proRow = randomUUID();
    await mutateOrderWorkspace(store, pro.id, {
      kind: 'courier',
      requestId: `pro-seed-${randomUUID()}`,
      operation: 'append',
      rows: [{ rowId: proRow, standardRow: { 받는사람: '프로', 상품명: '사과', 수량: '1' }, customColumns: [] }],
    });
    const proExport = await commitCourierExportForUser(pro.id, {
      ...exportBody,
      requestId: `pro-export-${randomUUID()}`,
      rows: [{ rowId: proRow, expectedRevision: 1 }],
    });
    expect(proExport.pointsCharged).toBe(0);
    expect((await raw.user.findUnique({ where: { id: pro.id }, select: { points: true } }))?.points).toBe(3000);

    const tight = await raw.user.upsert({
      where: { email: `order-tight-${stamp}@localhost.invalid` },
      update: { points: 1000, plan: 'FREE', nextPointDate: new Date('2027-06-01T00:00:00.000Z') },
      create: { email: `order-tight-${stamp}@localhost.invalid`, name: '천점', plan: 'FREE', points: 1000, nextPointDate: new Date('2027-06-01T00:00:00.000Z') },
    });
    const tightRow = randomUUID();
    await mutateOrderWorkspace(store, tight.id, {
      kind: 'courier',
      requestId: `tight-seed-${randomUUID()}`,
      operation: 'append',
      rows: [{ rowId: tightRow, standardRow: { 받는사람: '천점', 상품명: '사과', 수량: '1' }, customColumns: [] }],
    });
    const localCharge = raw.user.updateMany({
      where: { id: tight.id, points: { gte: 1000 } },
      data: { points: { decrement: 1000 } },
    });
    const sharedCharge = commitCourierExportForUser(tight.id, {
      ...exportBody,
      requestId: `tight-export-${randomUUID()}`,
      rows: [{ rowId: tightRow, expectedRevision: 1 }],
    }).then(
      (result) => ({ ok: true as const, charged: result.pointsCharged }),
      () => ({ ok: false as const, charged: 0 }),
    );
    const [localResult, sharedResult] = await Promise.all([localCharge, sharedCharge]);
    const tightPoints = (await raw.user.findUnique({ where: { id: tight.id }, select: { points: true } }))?.points ?? -1;
    expect(tightPoints).toBeGreaterThanOrEqual(0);
    expect(tightPoints).toBe(0);
    expect((localResult.count > 0 ? 1000 : 0) + sharedResult.charged).toBe(1000);
  });

  it('같은 가짜 주문 100·1000·2500건의 암호문과 테이블 용량을 잰다', async () => {
    const { mutateOrderWorkspace } = await import('@/app/lib/order-workspace/service');
    const { prismaOrderWorkspaceStore } = await import('@/app/lib/order-workspace/prisma-db');
    const { hardDeleteUserAccountById } = await import('@/app/lib/delete-user-account');
    const store = prismaOrderWorkspaceStore();
    const email = `order-size-${Date.now()}@localhost.invalid`;
    const user = await prisma.user.upsert({
      where: { email },
      update: {},
      create: { email, name: '용량', plan: 'FREE' },
    });
    const standardRow = {
      받는사람: '김하나',
      받는사람주소1: '서울시 강남구 테헤란로 1',
      상품명: '사과',
      수량: '1',
      배송메시지: '문앞',
    };
    const measure = async (label: string) => {
      const rows = await prisma.$queryRaw<{ ciphertext: number; relation: number }[]>`
        SELECT
          COALESCE(AVG(octet_length("rowCiphertext")), 0)::int AS ciphertext,
          pg_total_relation_size('"UserOrderRow"')::int AS relation
        FROM "UserOrderRow"
        WHERE "userId" = ${user.id} AND "rowCiphertext" IS NOT NULL
      `;
      console.log(`capacity-${label} ${JSON.stringify(rows[0] ?? {})}`);
      return rows[0];
    };
    let made = 0;
    const targets = [100, 1000, 2500];
    for (const target of targets) {
      while (made < target) {
        const count = Math.min(200, target - made);
        await mutateOrderWorkspace(store, user.id, {
          kind: 'courier',
          requestId: `size-${target}-${made}-${randomUUID()}`,
          operation: 'append',
          rows: Array.from({ length: count }, () => ({
            rowId: randomUUID(),
            standardRow,
            customColumns: [],
          })),
        });
        made += count;
      }
      const sample = await measure(String(target));
      expect(sample?.ciphertext ?? 0).toBeGreaterThan(100);
      expect(sample?.ciphertext ?? 0).toBeLessThan(800);
    }
    await hardDeleteUserAccountById(user.id);
  }, 180000);

  it('만료 정리는 스위치와 무관하게 암호문만 지우고 결제와 유효 데이터는 남긴다', async () => {
    process.env.ORDER_WORKSPACE_SYNC_ENABLED = 'false';
    process.env.ORDER_EXPORT_ENABLED = 'false';
    process.env.EXCLOAD_SYNC_AUDIENCE = 'disabled';
    const { mutateOrderWorkspace, purgeExpiredOrderRows, OrderWorkspaceConflictError } = await import(
      '@/app/lib/order-workspace/service'
    );
    const { prismaOrderWorkspaceStore } = await import('@/app/lib/order-workspace/prisma-db');
    const { commitCourierExportForUser } = await import('@/app/lib/order-workspace/prisma-export');
    const { hardDeleteUserAccountById } = await import('@/app/lib/delete-user-account');
    const store = prismaOrderWorkspaceStore();
    const db = prisma as unknown as {
      user: {
        upsert(args: unknown): Promise<{ id: string }>;
        update(args: unknown): Promise<unknown>;
      };
      userOrderRow: {
        findUnique(args: unknown): Promise<{ rowCiphertext: string | null; deletedAt: Date | null } | null>;
        update(args: unknown): Promise<unknown>;
        count(args: unknown): Promise<number>;
      };
      userOrderExport: {
        findFirst(args: unknown): Promise<{ id: string } | null>;
        update(args: unknown): Promise<unknown>;
        count(args: unknown): Promise<number>;
      };
      userOrderRequest: {
        updateMany(args: unknown): Promise<unknown>;
        count(args: unknown): Promise<number>;
      };
      userOrderDisposition: { count(args: unknown): Promise<number> };
      payment: {
        create(args: unknown): Promise<{ id: string }>;
        findUnique(args: unknown): Promise<{ id: string } | null>;
      };
    };
    const email = `order-ws-purge-${randomUUID()}@localhost.invalid`;
    const user = await db.user.upsert({
      where: { email },
      update: { points: 5000, plan: 'FREE', nextPointDate: new Date('2027-06-01T00:00:00.000Z') },
      create: {
        email,
        name: '만료정리',
        plan: 'FREE',
        points: 5000,
        nextPointDate: new Date('2027-06-01T00:00:00.000Z'),
      },
    });
    const liveId = randomUUID();
    const expiredId = randomUUID();
    await mutateOrderWorkspace(store, user.id, {
      kind: 'courier',
      requestId: `purge-live-${randomUUID()}`,
      operation: 'append',
      rows: [{ rowId: liveId, standardRow: { 받는사람: '유지김' }, customColumns: [] }],
    });
    await mutateOrderWorkspace(store, user.id, {
      kind: 'courier',
      requestId: `purge-old-${randomUUID()}`,
      operation: 'append',
      rows: [{ rowId: expiredId, standardRow: { 받는사람: '만료김' }, customColumns: [] }],
    });
    await db.userOrderRow.update({
      where: { id: expiredId },
      data: { expiresAt: new Date('2020-01-01T00:00:00.000Z') },
    });
    const exported = await commitCourierExportForUser(user.id, {
      requestId: `purge-export-${randomUUID()}`,
      fileName: 'purge.xlsx',
      templateLabel: '받는분성명',
      courierHeaders: ['받는분성명'],
      mappedBaseHeaders: ['받는사람'],
      fixedInput: {},
      rows: [{ rowId: liveId, expectedRevision: 1 }],
      outputOverrides: {},
    });
    await db.userOrderExport.update({
      where: { id: exported.exportId },
      data: { expiresAt: new Date('2020-01-01T00:00:00.000Z') },
    });
    await db.userOrderRequest.updateMany({
      where: { userId: user.id },
      data: { createdAt: new Date('2020-01-01T00:00:00.000Z') },
    });
    const payment = await db.payment.create({
      data: {
        userId: user.id,
        email,
        plan: 'FREE',
        amount: 3000,
        paymentProvider: 'TOSS',
        tossOrderId: `purge-ledger-${user.id}`,
        tossPaymentKey: 'toss_purge_ledger_key',
      },
    });

    const first = await purgeExpiredOrderRows(store, new Date('2026-12-15T00:00:00.000Z'));
    const second = await purgeExpiredOrderRows(store, new Date('2026-12-15T00:00:00.000Z'));
    const parallel = await Promise.all([
      purgeExpiredOrderRows(store, new Date('2026-12-15T00:00:00.000Z')),
      purgeExpiredOrderRows(store, new Date('2026-12-15T00:00:00.000Z')),
    ]);
    expect(first.tombstoned).toBeGreaterThanOrEqual(1);
    expect(first.exportsDeleted).toBeGreaterThanOrEqual(1);
    expect(first.requestsDeleted).toBeGreaterThanOrEqual(1);
    expect(first.incomplete).toBe(false);
    expect(second.tombstoned + second.removed + second.exportsDeleted).toBe(0);
    expect(second.incomplete).toBe(false);
    expect(parallel.every((item) => item.tombstoned + item.removed + item.exportsDeleted === 0)).toBe(true);

    const expiredRow = await db.userOrderRow.findUnique({
      where: { id: expiredId },
      select: { rowCiphertext: true, deletedAt: true },
    });
    expect(expiredRow?.rowCiphertext).toBeNull();
    expect(expiredRow?.deletedAt).not.toBeNull();
    expect(await db.userOrderExport.count({ where: { id: exported.exportId } })).toBe(0);
    expect(await db.userOrderDisposition.count({ where: { rowId: expiredId } })).toBe(1);
    expect(await db.userOrderRow.count({ where: { id: liveId, deletedAt: null } })).toBe(0);
    expect(await db.payment.findUnique({ where: { id: payment.id }, select: { id: true } })).toEqual({
      id: payment.id,
    });
    await expect(
      mutateOrderWorkspace(store, user.id, {
        kind: 'courier',
        requestId: `purge-revive-${randomUUID()}`,
        operation: 'append',
        rows: [{ rowId: expiredId, standardRow: { 받는사람: '부활' }, customColumns: [] }],
      }),
    ).rejects.toBeInstanceOf(OrderWorkspaceConflictError);
    await hardDeleteUserAccountById(user.id);
  });

  it('배치 크기보다 많은 만료 행은 이어 지우고 시간 예산이 끝나면 incomplete로 남긴다', async () => {
    const { mutateOrderWorkspace, purgeExpiredOrderRows } = await import(
      '@/app/lib/order-workspace/service'
    );
    const { prismaOrderWorkspaceStore } = await import('@/app/lib/order-workspace/prisma-db');
    const { hardDeleteUserAccountById } = await import('@/app/lib/delete-user-account');
    const store = prismaOrderWorkspaceStore();
    const { PrismaClient } = await import('@prisma/client');
    const db = new PrismaClient() as unknown as {
      user: {
        upsert(args: unknown): Promise<{ id: string }>;
      };
      userOrderRow: {
        updateMany(args: unknown): Promise<unknown>;
        count(args: unknown): Promise<number>;
      };
    };
    const email = `order-ws-purge-batch-${randomUUID()}@localhost.invalid`;
    const user = await db.user.upsert({
      where: { email },
      update: { points: 1000, plan: 'FREE', nextPointDate: new Date('2027-06-01T00:00:00.000Z') },
      create: {
        email,
        name: '배치만료',
        plan: 'FREE',
        points: 1000,
        nextPointDate: new Date('2027-06-01T00:00:00.000Z'),
      },
    });
    const rowIds = Array.from({ length: 25 }, () => randomUUID());
    for (let i = 0; i < rowIds.length; i += 5) {
      await mutateOrderWorkspace(store, user.id, {
        kind: 'courier',
        requestId: `purge-batch-${i}-${randomUUID()}`,
        operation: 'append',
        rows: rowIds.slice(i, i + 5).map((rowId) => ({
          rowId,
          standardRow: { 받는사람: '배치김' },
          customColumns: [],
        })),
      });
    }
    await db.userOrderRow.updateMany({
      where: { userId: user.id, id: { in: rowIds } },
      data: { expiresAt: new Date('2020-01-01T00:00:00.000Z') },
    });

    const partial = await purgeExpiredOrderRows(store, new Date('2026-12-15T00:00:00.000Z'), {
      batchSize: 7,
      deadlineMs: Date.now() - 1,
    });
    expect(partial.incomplete).toBe(true);
    expect(partial.tombstoned + partial.removed).toBe(0);

    const firstPass = await purgeExpiredOrderRows(store, new Date('2026-12-15T00:00:00.000Z'), {
      batchSize: 7,
    });
    expect(firstPass.incomplete).toBe(false);
    expect(firstPass.tombstoned).toBe(25);
    expect(
      await db.userOrderRow.count({
        where: { userId: user.id, id: { in: rowIds }, rowCiphertext: { not: null } },
      }),
    ).toBe(0);

    const secondPass = await purgeExpiredOrderRows(store, new Date('2026-12-15T00:00:00.000Z'), {
      batchSize: 7,
    });
    expect(secondPass.tombstoned).toBe(0);
    expect(secondPass.incomplete).toBe(false);
    await hardDeleteUserAccountById(user.id);
  });
});
