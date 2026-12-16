import { afterEach, describe, expect, it } from 'vitest';
import {
  courierLinkedLocalDownloadBlock,
  courierSharedDownloadBlock,
} from '@/app/lib/order-workspace/policy';
import { decideInitialLink, planStaleRecovery } from '@/app/lib/order-workspace/persist';
import {
  mutateOrderWorkspace,
  listOrderWorkspace,
  OrderWorkspaceConflictError,
  OrderWorkspaceStaleError,
} from '@/app/lib/order-workspace/service';
import type { OrderWorkspaceStore, OrderWorkspaceTx, StoredOrderRow } from '@/app/lib/order-workspace/store';

const ROW = '11111111-1111-4111-8111-111111111111';
const ROW_B = '22222222-2222-4222-8222-222222222222';

class MemoryStore implements OrderWorkspaceStore {
  workspaces = new Map<string, { id: string; userId: string; kind: string; cursor: number; generation: number; retainedCursor: number }>();
  requests = new Map<string, { payloadHash: string; resultJson: string; workspaceId?: string }>();
  rows = new Map<string, StoredOrderRow & { userId: string; workspaceId: string }>();
  dispositions = new Map<string, { rowId: string; workspaceId: string }>();

  async transaction<T>(work: (tx: OrderWorkspaceTx) => Promise<T>): Promise<T> {
    const tx: OrderWorkspaceTx = {
      lockWorkspace: async (userId, kind) => {
        const key = `${userId}:${kind}`;
        const found = this.workspaces.get(key);
        if (found) return { id: found.id, cursor: found.cursor, generation: found.generation, retainedCursor: found.retainedCursor };
        const created = { id: `ws-${this.workspaces.size + 1}`, userId, kind, cursor: 0, generation: 1, retainedCursor: 0 };
        this.workspaces.set(key, created);
        return { id: created.id, cursor: 0, generation: 1, retainedCursor: 0 };
      },
      findRequest: async (userId, requestId) => this.requests.get(`${userId}:${requestId}`) ?? null,
      saveRequest: async (input) => {
        this.requests.set(`${input.userId}:${input.requestId}`, {
          payloadHash: input.payloadHash,
          resultJson: input.resultJson,
          workspaceId: input.workspaceId,
        });
      },
      countActive: async (workspaceId) =>
        [...this.rows.values()].filter((row) => row.workspaceId === workspaceId && !row.deletedAt).length,
      sumBytes: async (workspaceId) =>
        [...this.rows.values()]
          .filter((row) => row.workspaceId === workspaceId && !row.deletedAt)
          .reduce((sum, row) => sum + (row.rowCiphertext?.length ?? 0) + (row.customCiphertext?.length ?? 0), 0),
      findRows: async (workspaceId, rowIds) =>
        [...this.rows.values()].filter((row) => row.workspaceId === workspaceId && rowIds.includes(row.rowId)),
      insertRow: async (input) => {
        this.rows.set(input.rowId, input);
      },
      updateRow: async (workspaceId, rowId, expectedRevision, data) => {
        const current = this.rows.get(rowId);
        if (!current || current.workspaceId !== workspaceId || current.revision !== expectedRevision || current.deletedAt) {
          return false;
        }
        this.rows.set(rowId, { ...current, ...data, rowId });
        return true;
      },
      listChanges: async (workspaceId, since) =>
        [...this.rows.values()].filter(
          (row) => row.workspaceId === workspaceId && (since == null || row.changeCursor > since),
        ),
      readCursor: async (workspaceId) =>
        [...this.workspaces.values()].find((item) => item.id === workspaceId)?.cursor ?? 0,
      bumpCursor: async (workspaceId) => {
        const found = [...this.workspaces.values()].find((item) => item.id === workspaceId);
        if (!found) return 0;
        found.cursor += 1;
        return found.cursor;
      },
      findDispositions: async (rowIds) =>
        [...this.dispositions.values()].filter((item) => rowIds.includes(item.rowId)),
      saveDisposition: async (input) => {
        this.dispositions.set(input.rowId, { rowId: input.rowId, workspaceId: input.workspaceId });
      },
      listDispositions: async (workspaceId) =>
        [...this.dispositions.values()].filter((item) => item.workspaceId === workspaceId),
      listRequestResults: async (workspaceId) =>
        [...this.requests.values()].filter((item) => item.workspaceId === workspaceId).map((item) => item.resultJson),
      noteRetainedCursor: async (workspaceId, cursor) => {
        const found = [...this.workspaces.values()].find((item) => item.id === workspaceId);
        if (!found) return;
        found.retainedCursor = cursor;
        found.generation += 1;
      },
    };
    return work(tx);
  }

  async purgeExpired() {
    return { tombstoned: 0, removed: 0, exportsDeleted: 0, requestsDeleted: 0, incomplete: false };
  }
}

describe('order workspace mutations', () => {
  const previous = process.env.EXCLOAD_ORDER_WORKSPACE_KEY;

  afterEach(() => {
    if (previous == null) delete process.env.EXCLOAD_ORDER_WORKSPACE_KEY;
    else process.env.EXCLOAD_ORDER_WORKSPACE_KEY = previous;
  });

  it('추가 재전송은 건수를 늘리지 않고 다른 본문은 거절한다', async () => {
    process.env.EXCLOAD_ORDER_WORKSPACE_KEY = Buffer.alloc(32, 9).toString('base64');
    const store = new MemoryStore();
    const input = {
      kind: 'courier' as const,
      requestId: 'append-request-1',
      operation: 'append' as const,
      rows: [{ rowId: ROW, standardRow: { 받는사람: '김' }, customColumns: [{ sourceKey: 'a\u001fb', header: '메모', value: '남김' }] }],
    };
    const first = await mutateOrderWorkspace(store, 'user-a', input);
    const replay = await mutateOrderWorkspace(store, 'user-a', input);
    expect(replay.replayed).toBe(true);
    expect(replay.rows).toEqual(first.rows);
    expect(store.rows.size).toBe(1);
    await expect(
      mutateOrderWorkspace(store, 'user-a', {
        ...input,
        rows: [{ rowId: ROW, standardRow: { 받는사람: '다른사람' }, customColumns: [] }],
      }),
    ).rejects.toBeInstanceOf(OrderWorkspaceConflictError);
    const second = await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'append-request-2',
      operation: 'append',
      rows: [{ rowId: ROW_B, standardRow: { 받는사람: '이' }, customColumns: [] }],
    });
    expect(second.rows).toHaveLength(1);
    expect(store.rows.size).toBe(2);
  });

  it('같은 주문 수정은 revision이 맞을 때만 되고 삭제한 행은 다시 생기지 않는다', async () => {
    process.env.EXCLOAD_ORDER_WORKSPACE_KEY = Buffer.alloc(32, 9).toString('base64');
    const store = new MemoryStore();
    await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'append-request-3',
      operation: 'append',
      rows: [{ rowId: ROW, standardRow: { 수량: '1' }, customColumns: [] }],
    });
    const expiresAtOnCreate = store.rows.get(ROW)?.expiresAt.toISOString();
    expect(expiresAtOnCreate).toBeTruthy();
    const patched = await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'patch-request-1',
      operation: 'patch',
      rows: [{ rowId: ROW, expectedRevision: 1, standardRow: { 수량: '2' }, customColumns: [] }],
    });
    expect(patched.rows[0]?.revision).toBe(2);
    expect(store.rows.get(ROW)?.expiresAt.toISOString()).toBe(expiresAtOnCreate);
    await expect(
      mutateOrderWorkspace(store, 'user-a', {
        kind: 'courier',
        requestId: 'patch-request-2',
        operation: 'patch',
        rows: [{ rowId: ROW, expectedRevision: 1, standardRow: { 수량: '9' }, customColumns: [] }],
      }),
    ).rejects.toBeInstanceOf(OrderWorkspaceConflictError);
    const removed = await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'delete-request-1',
      operation: 'delete',
      rows: [{ rowId: ROW, expectedRevision: 2 }],
    });
    expect(removed.rows[0]?.deleted).toBe(true);
    await expect(
      mutateOrderWorkspace(store, 'user-a', {
        kind: 'courier',
        requestId: 'append-again-1111',
        operation: 'append',
        rows: [{ rowId: ROW, standardRow: { 수량: '3' }, customColumns: [] }],
      }),
    ).rejects.toBeInstanceOf(OrderWorkspaceConflictError);
    store.rows.delete(ROW);
    await expect(
      mutateOrderWorkspace(store, 'user-a', {
        kind: 'courier',
        requestId: 'append-after-purge-11',
        operation: 'append',
        rows: [{ rowId: ROW, standardRow: { 수량: '4' }, customColumns: [] }],
      }),
    ).rejects.toBeInstanceOf(OrderWorkspaceConflictError);
    const listed = await listOrderWorkspace(store, 'user-a', 'courier', null);
    expect(listed.rows.some((row) => row.rowId === ROW && !row.deleted)).toBe(false);
    expect(listed.mode).toBe('full');
    const other = await listOrderWorkspace(store, 'user-b', 'courier', null);
    expect(other.rows).toHaveLength(0);
  });

  it('오래된 요청과 이전 세대는 거절하고 끊긴 커서는 전체를 다시 준다', async () => {
    process.env.EXCLOAD_ORDER_WORKSPACE_KEY = Buffer.alloc(32, 9).toString('base64');
    const store = new MemoryStore();
    await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'fresh-append-1',
      operation: 'append',
      rows: [{ rowId: ROW, standardRow: { 수량: '1' }, customColumns: [] }],
    });
    await expect(
      mutateOrderWorkspace(store, 'user-a', {
        kind: 'courier',
        requestId: 'stale-issued-1',
        operation: 'append',
        issuedAt: '2020-01-01T00:00:00.000Z',
        rows: [{ rowId: ROW_B, standardRow: { 수량: '1' }, customColumns: [] }],
      }),
    ).rejects.toBeInstanceOf(OrderWorkspaceStaleError);
    const workspace = [...store.workspaces.values()][0];
    expect(workspace).toBeTruthy();
    workspace!.generation = 4;
    workspace!.retainedCursor = 9;
    await expect(
      mutateOrderWorkspace(store, 'user-a', {
        kind: 'courier',
        requestId: 'stale-generation-1',
        operation: 'append',
        workspaceGeneration: 1,
        rows: [{ rowId: ROW_B, standardRow: { 수량: '2' }, customColumns: [] }],
      }),
    ).rejects.toBeInstanceOf(OrderWorkspaceStaleError);
    const refresh = await listOrderWorkspace(store, 'user-a', 'courier', 1);
    expect(refresh.mode).toBe('refresh');
    expect(refresh.rows.some((row) => row.rowId === ROW && !row.deleted)).toBe(true);
    expect(store.rows.has(ROW_B)).toBe(false);
  });

  it('암호를 읽지 못하면 빈 목록으로 보지 않고 저장된 행을 남긴다', async () => {
    process.env.EXCLOAD_ORDER_WORKSPACE_KEY = Buffer.alloc(32, 9).toString('base64');
    const store = new MemoryStore();
    await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'cipher-seed-1',
      operation: 'append',
      rows: [{ rowId: ROW, standardRow: { 받는사람: '김하나' }, customColumns: [] }],
    });
    const stored = store.rows.get(ROW);
    expect(stored?.rowCiphertext).toBeTruthy();
    stored!.rowCiphertext = 'broken';
    const listed = await listOrderWorkspace(store, 'user-a', 'courier', null);
    expect(listed.decryptStatus).toBe('failed');
    expect(listed.rows.some((row) => row.rowId === ROW && !row.deleted)).toBe(false);
    expect(store.rows.get(ROW)?.rowCiphertext).toBe('broken');
    expect(listed.acknowledgedRowIds).toContain(ROW);
  });

  it('일부만 읽히면 읽은 주문은 보여주고 깨진 행은 지우지 않는다', async () => {
    process.env.EXCLOAD_ORDER_WORKSPACE_KEY = Buffer.alloc(32, 9).toString('base64');
    const store = new MemoryStore();
    await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'cipher-seed-partial',
      operation: 'append',
      rows: [
        { rowId: ROW, standardRow: { 받는사람: '김하나' }, customColumns: [] },
        { rowId: ROW_B, standardRow: { 받는사람: '박둘' }, customColumns: [] },
      ],
    });
    store.rows.get(ROW_B)!.rowCiphertext = 'broken';
    const listed = await listOrderWorkspace(store, 'user-a', 'courier', null);
    expect(listed.decryptStatus).toBe('partial');
    expect(listed.rows.some((row) => row.rowId === ROW && row.standardRow?.받는사람 === '김하나')).toBe(true);
    expect(listed.rows.some((row) => row.rowId === ROW_B && !row.deleted)).toBe(false);
    expect(store.rows.get(ROW_B)?.rowCiphertext).toBe('broken');
  });
});

describe('stale outbox keeps unsent orders', () => {
  const done = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const fresh = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const unknown = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  it('완료된 주문은 빼고 아직 서버에 없는 신규 주문은 새 요청으로 남긴다', () => {
    const plan = planStaleRecovery({
      generation: 4,
      now: '2026-12-15T05:00:00.000Z',
      nextRequestId: () => 'fresh-request',
      serverChecked: true,
      acknowledgedRowIds: [done],
      serverActiveIds: [],
      serverDeletedIds: [done],
      outbox: [
        {
          requestId: 'old-done',
          issuedAt: '2026-12-15T00:00:00.000Z',
          workspaceGeneration: 1,
          operation: 'append',
          rows: [{ rowId: done, standardRow: { 받는사람: '완료' } }],
        },
        {
          requestId: 'old-new',
          issuedAt: '2026-12-15T00:00:00.000Z',
          workspaceGeneration: 1,
          operation: 'append',
          rows: [{ rowId: fresh, standardRow: { 받는사람: '신규' } }],
        },
      ],
    });
    expect(plan.uncertain).toBe(false);
    expect(plan.dropPreviewIds).toEqual([done]);
    expect(plan.outbox).toHaveLength(1);
    expect(plan.outbox[0]).toMatchObject({
      requestId: 'fresh-request',
      workspaceGeneration: 4,
      operation: 'append',
    });
    expect(plan.outbox[0]?.requestId).not.toBe('old-new');
    expect(plan.outbox[0]?.rows[0]?.rowId).toBe(fresh);
    expect(plan.outbox[0]?.rows[0]?.standardRow).toEqual({ 받는사람: '신규' });
  });

  it('이미 저장된 추가와 삭제된 수정을 지우고 확인 불가 항목은 다시 보내지 않는다', () => {
    const plan = planStaleRecovery({
      generation: 3,
      now: '2026-12-15T05:00:00.000Z',
      nextRequestId: () => 'should-not-send',
      serverChecked: true,
      acknowledgedRowIds: ['live', done, unknown],
      serverActiveIds: ['live'],
      serverDeletedIds: [done],
      outbox: [
        {
          requestId: 'stored-append',
          operation: 'append',
          rows: [{ rowId: 'live', standardRow: { 받는사람: '저장됨' } }],
        },
        {
          requestId: 'old-patch',
          operation: 'patch',
          rows: [{ rowId: done, expectedRevision: 2, standardRow: { 받는사람: '삭제됨' } }],
        },
        {
          requestId: 'unknown-patch',
          operation: 'patch',
          rows: [{ rowId: unknown, expectedRevision: 1, standardRow: { 받는사람: '모름' } }],
        },
      ],
    });
    expect(plan.outbox.map((item) => item.requestId)).toEqual(['unknown-patch']);
    expect(plan.outbox[0]?.hold).toBe(true);
    expect(plan.outbox[0]?.requestId).toBe('unknown-patch');
    expect(plan.uncertain).toBe(true);
    expect(plan.dropPreviewIds).toContain(done);
  });

  it('저장 기록이 있는 주문은 목록에 없어도 새 주문으로 다시 보내지 않는다', () => {
    const plan = planStaleRecovery({
      generation: 5,
      now: '2026-12-15T05:00:00.000Z',
      nextRequestId: () => 'must-not-resend',
      serverChecked: true,
      acknowledgedRowIds: [fresh],
      serverActiveIds: [],
      serverDeletedIds: [],
      outbox: [{
        requestId: 'lost-response',
        operation: 'append',
        rows: [{ rowId: fresh, standardRow: { 받는사람: '기록있음' } }],
      }],
    });
    expect(plan.outbox).toHaveLength(1);
    expect(plan.outbox[0]?.hold).toBe(true);
    expect(plan.outbox[0]?.requestId).toBe('lost-response');
    expect(plan.uncertain).toBe(true);
  });
});

describe('order workspace link and download guard', () => {
  it('로컬과 서버가 다르면 자동으로 합치지 않는다', () => {
    expect(decideInitialLink({ localIds: [], serverIds: ['a'], hasTemplate: true })).toBe('apply-server');
    expect(decideInitialLink({ localIds: ['a'], serverIds: [], hasTemplate: true })).toBe('local-only');
    expect(decideInitialLink({ localIds: ['a'], serverIds: ['b'], hasTemplate: true })).toBe('conflict');
    expect(decideInitialLink({ localIds: ['a'], serverIds: ['a', 'b'], hasTemplate: false })).toBe('need-template');
  });

  it('동기화가 켜진 택배 화면만 공통 다운로드를 막는다', () => {
    expect(courierSharedDownloadBlock({ syncClientEnabled: true, exportClientEnabled: false, macroVariant: false })).toContain('포인트');
    expect(courierSharedDownloadBlock({ syncClientEnabled: true, exportClientEnabled: true, macroVariant: false })).toBeNull();
    expect(courierSharedDownloadBlock({ syncClientEnabled: false, exportClientEnabled: false, macroVariant: false })).toBeNull();
    expect(courierSharedDownloadBlock({ syncClientEnabled: true, exportClientEnabled: false, macroVariant: true })).toBeNull();
    expect(
      courierLinkedLocalDownloadBlock({
        syncClientEnabled: false,
        exportClientEnabled: false,
        macroVariant: false,
        linkedRowIds: [ROW],
        previewRowIds: [ROW],
      }),
    ).toContain('서버에 연결된 주문');
    expect(
      courierLinkedLocalDownloadBlock({
        syncClientEnabled: false,
        exportClientEnabled: false,
        macroVariant: false,
        linkedRowIds: [ROW],
        previewRowIds: [ROW_B],
      }),
    ).toBeNull();
  });

  it('두 기기가 번갈아 추가하면 공통 작업공간 건수가 6·9·11로 늘어난다', async () => {
    process.env.EXCLOAD_ORDER_WORKSPACE_KEY = Buffer.alloc(32, 9).toString('base64');
    const store = new MemoryStore();
    const ids = (count: number, prefix: string) =>
      Array.from({ length: count }, (_, index) => `aaaaaaaa-aaaa-4aaa-8aaa-${prefix}${String(index).padStart(11, '0')}`);
    const pcFirst = ids(6, '1');
    await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'pc-first-append-01',
      operation: 'append',
      rows: pcFirst.map((rowId, index) => ({
        rowId,
        standardRow: { 받는사람: `피씨${index + 1}`, 수량: '1' },
        customColumns: [],
      })),
    });
    const mobileView = await listOrderWorkspace(store, 'user-a', 'courier', null);
    expect(mobileView.rows.filter((row) => !row.deleted)).toHaveLength(6);

    const mobileAdd = ids(3, '2');
    await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'mobile-add-append-01',
      operation: 'append',
      rows: mobileAdd.map((rowId, index) => ({
        rowId,
        standardRow: { 받는사람: `모바일${index + 1}`, 수량: '1' },
        customColumns: [],
      })),
    });
    const afterMobile = await listOrderWorkspace(store, 'user-a', 'courier', mobileView.cursor);
    expect(afterMobile.rows.filter((row) => !row.deleted)).toHaveLength(3);
    const bothNine = await listOrderWorkspace(store, 'user-a', 'courier', null);
    expect(bothNine.rows.filter((row) => !row.deleted)).toHaveLength(9);

    const pcAdd = ids(2, '3');
    await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'pc-second-append-01',
      operation: 'append',
      rows: pcAdd.map((rowId, index) => ({
        rowId,
        standardRow: { 받는사람: `추가${index + 1}`, 수량: '1' },
        customColumns: [],
      })),
    });
    const bothEleven = await listOrderWorkspace(store, 'user-a', 'courier', null);
    expect(bothEleven.rows.filter((row) => !row.deleted)).toHaveLength(11);

    const concurrentA = ids(1, '4')[0]!;
    const concurrentB = ids(1, '5')[0]!;
    await Promise.all([
      mutateOrderWorkspace(store, 'user-a', {
        kind: 'courier',
        requestId: 'concurrent-append-a1',
        operation: 'append',
        rows: [{ rowId: concurrentA, standardRow: { 받는사람: '동시A' }, customColumns: [] }],
      }),
      mutateOrderWorkspace(store, 'user-a', {
        kind: 'courier',
        requestId: 'concurrent-append-b1',
        operation: 'append',
        rows: [{ rowId: concurrentB, standardRow: { 받는사람: '동시B' }, customColumns: [] }],
      }),
    ]);
    const afterConcurrent = await listOrderWorkspace(store, 'user-a', 'courier', null);
    expect(afterConcurrent.rows.filter((row) => !row.deleted)).toHaveLength(13);

    await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'edit-pc-row-0001',
      operation: 'patch',
      rows: [{ rowId: pcFirst[0]!, expectedRevision: 1, standardRow: { 받는사람: '수정됨', 수량: '1' }, customColumns: [] }],
    });
    await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'delete-mobile-01',
      operation: 'delete',
      rows: [{ rowId: mobileAdd[0]!, expectedRevision: 1 }],
    });
    const afterEdit = await listOrderWorkspace(store, 'user-a', 'courier', null);
    expect(afterEdit.rows.find((row) => row.rowId === pcFirst[0])?.standardRow?.받는사람).toBe('수정됨');
    expect(afterEdit.rows.some((row) => row.rowId === mobileAdd[0] && !row.deleted)).toBe(false);
    expect(afterEdit.rows.filter((row) => !row.deleted)).toHaveLength(12);

    const otherAccount = await listOrderWorkspace(store, 'user-b', 'courier', null);
    expect(otherAccount.rows).toHaveLength(0);
  });

  it('저장 응답 cursor로 건너뛰면 동시 추가가 빠지고 이전 cursor로 보면 모두 온다', async () => {
    process.env.EXCLOAD_ORDER_WORKSPACE_KEY = Buffer.alloc(32, 9).toString('base64');
    const store = new MemoryStore();
    await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'seed-cursor-1',
      operation: 'append',
      rows: [{ rowId: ROW, standardRow: { 받는사람: '기존' }, customColumns: [] }],
    });
    const before = await listOrderWorkspace(store, 'user-a', 'courier', null);
    const remote = await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'remote-cursor-1',
      operation: 'append',
      rows: [{ rowId: ROW_B, standardRow: { 받는사람: '원격추가' }, customColumns: [] }],
    });
    const localId = '33333333-3333-4333-8333-333333333333';
    const local = await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'local-cursor-1',
      operation: 'append',
      rows: [{ rowId: localId, standardRow: { 받는사람: '로컬추가' }, customColumns: [] }],
    });
    const skipped = await listOrderWorkspace(store, 'user-a', 'courier', local.cursor);
    expect(skipped.rows.some((row) => row.rowId === ROW_B)).toBe(false);
    const recovered = await listOrderWorkspace(store, 'user-a', 'courier', before.cursor);
    expect(recovered.rows.map((row) => row.rowId).sort()).toEqual([ROW_B, localId].sort());
    const skippedRemote = await listOrderWorkspace(store, 'user-a', 'courier', remote.cursor);
    expect(skippedRemote.rows.some((row) => row.rowId === ROW_B)).toBe(false);
    expect(skippedRemote.rows.some((row) => row.rowId === localId)).toBe(true);
    expect(remote.cursor).toBeLessThan(local.cursor);
  });

  it('동시 수정과 삭제는 revision 충돌로 한쪽을 덮지 않는다', async () => {
    process.env.EXCLOAD_ORDER_WORKSPACE_KEY = Buffer.alloc(32, 9).toString('base64');
    const store = new MemoryStore();
    await mutateOrderWorkspace(store, 'user-a', {
      kind: 'courier',
      requestId: 'conflict-seed-1',
      operation: 'append',
      rows: [{ rowId: ROW, standardRow: { 받는사람: '원본', 수량: '1' }, customColumns: [] }],
    });
    const results = await Promise.allSettled([
      mutateOrderWorkspace(store, 'user-a', {
        kind: 'courier',
        requestId: 'conflict-edit-1',
        operation: 'patch',
        rows: [{ rowId: ROW, expectedRevision: 1, standardRow: { 받는사람: '수정A', 수량: '1' }, customColumns: [] }],
      }),
      mutateOrderWorkspace(store, 'user-a', {
        kind: 'courier',
        requestId: 'conflict-delete-1',
        operation: 'delete',
        rows: [{ rowId: ROW, expectedRevision: 1 }],
      }),
    ]);
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((item) => item.status === 'rejected')).toHaveLength(1);
    const listed = await listOrderWorkspace(store, 'user-a', 'courier', null);
    const live = listed.rows.find((row) => row.rowId === ROW && !row.deleted);
    const deleted = listed.rows.find((row) => row.rowId === ROW && row.deleted);
    expect(Boolean(live) !== Boolean(deleted)).toBe(true);
    if (live) expect(live.standardRow?.받는사람).toBe('수정A');
  });
});
