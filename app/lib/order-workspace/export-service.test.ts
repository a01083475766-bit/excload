import { afterEach, describe, expect, it } from 'vitest';
import {
  commitCourierExport,
  OrderExportPaymentError,
  type CourierExportInput,
  type ExportDatabase,
  type ExportTx,
} from '@/app/lib/order-workspace/export-service';
import { encryptOrderPayload, orderRowAad } from '@/app/lib/order-workspace/crypto';
import { canonicalJson } from '@/app/lib/workspace-settings/canonical';
import { OrderWorkspaceConflictError } from '@/app/lib/order-workspace/service';
import type { StoredOrderRow } from '@/app/lib/order-workspace/store';

const ROW_A = '11111111-1111-4111-8111-111111111111';
const ROW_B = '22222222-2222-4222-8222-222222222222';

class MemoryExport implements ExportDatabase {
  rows = new Map<string, StoredOrderRow>();
  requests = new Map<string, { payloadHash: string; resultJson: string }>();
  exports = new Map<string, { fileName: string; templateLabel: string; workspaceId: string; snapshotCiphertext: string; snapshotIv: string; snapshotAuthTag: string; pointsCharged: number }>();
  dispositions = new Set<string>();
  charges = 0;
  failCharge = false;
  failSave = false;

  async transaction<T>(work: (tx: ExportTx) => Promise<T>): Promise<T> {
    const snapshot = {
      rows: new Map(this.rows),
      requests: new Map(this.requests),
      exports: new Map(this.exports),
      dispositions: new Set(this.dispositions),
      charges: this.charges,
    };
    const tx: ExportTx = {
      lockWorkspace: async () => ({ id: 'ws-1', cursor: 1 }),
      findRequest: async (_userId, requestId) => this.requests.get(requestId) ?? null,
      findExport: async (_userId, exportId) => this.exports.get(exportId) ?? null,
      findRows: async () => [...this.rows.values()],
      findDispositions: async (rowIds) =>
        [...this.dispositions].filter((rowId) => rowIds.includes(rowId)).map((rowId) => ({ rowId })),
      bumpCursor: async () => 2,
      completeRow: async (_workspaceId, rowId, expectedRevision) => {
        const current = this.rows.get(rowId);
        if (!current || current.deletedAt || current.revision !== expectedRevision) return false;
        this.rows.set(rowId, { ...current, deletedAt: new Date(), revision: expectedRevision + 1, rowCiphertext: null });
        return true;
      },
      saveDisposition: async (input) => {
        this.dispositions.add(input.rowId);
      },
      saveRequest: async (input) => {
        this.requests.set(input.requestId, { payloadHash: input.payloadHash, resultJson: input.resultJson });
      },
      saveExport: async (input) => {
        if (this.failSave) throw new Error('history-save-failed');
        this.exports.set(input.id, {
          fileName: input.fileName,
          templateLabel: input.templateLabel,
          workspaceId: input.workspaceId,
          snapshotCiphertext: input.snapshotCiphertext,
          snapshotIv: input.snapshotIv,
          snapshotAuthTag: input.snapshotAuthTag,
          pointsCharged: input.pointsCharged,
        });
      },
      charge: async () => {
        if (this.failCharge) throw new OrderExportPaymentError();
        this.charges += 1;
        return { charged: 1000, pointHistoryId: 'point-1', points: 3678 };
      },
    };
    try {
      return await work(tx);
    } catch (error) {
      this.rows = snapshot.rows;
      this.requests = snapshot.requests;
      this.exports = snapshot.exports;
      this.dispositions = snapshot.dispositions;
      this.charges = snapshot.charges;
      throw error;
    }
  }
}

function stored(rowId: string, standardRow: Record<string, string>): StoredOrderRow {
  const encrypted = encryptOrderPayload(
    canonicalJson(standardRow),
    orderRowAad('user-a', 'ws-1', rowId, 'row'),
  );
  return {
    rowId,
    revision: 1,
    changeCursor: 1,
    deletedAt: null,
    expiresAt: new Date('2027-01-01T00:00:00.000Z'),
    batchRequestId: 'batch-1',
    rowCiphertext: encrypted.ciphertext,
    rowIv: encrypted.iv,
    rowAuthTag: encrypted.authTag,
    customCiphertext: null,
    customIv: null,
    customAuthTag: null,
    encryptionKeyVersion: encrypted.keyVersion,
  };
}

function input(rows: CourierExportInput['rows'], requestId = 'export-request-1'): CourierExportInput {
  return {
    requestId,
    fileName: 'orders.xlsx',
    templateLabel: 'CJ',
    courierHeaders: ['수취인', '주소', '상품', '수량', '배송요청', '보내는분성명'],
    mappedBaseHeaders: ['받는사람', '받는사람주소1', '상품명', '수량', '배송메시지', '보내는사람'],
    fixedInput: { 보내는분성명: '엑클상점' },
    rows,
    outputOverrides: {},
  };
}

describe('courier export commit', () => {
  const previous = process.env.EXCLOAD_ORDER_WORKSPACE_KEY;

  afterEach(() => {
    if (previous == null) delete process.env.EXCLOAD_ORDER_WORKSPACE_KEY;
    else process.env.EXCLOAD_ORDER_WORKSPACE_KEY = previous;
  });

  it('같은 상품명과 수량이어도 각 수취인을 유지하고 재전송은 다시 차감하지 않는다', async () => {
    process.env.EXCLOAD_ORDER_WORKSPACE_KEY = Buffer.alloc(32, 7).toString('base64');
    const db = new MemoryExport();
    db.rows.set(ROW_A, stored(ROW_A, { 받는사람: '김하나', 받는사람주소1: '서울1', 상품명: '사과', 수량: '2', 배송메시지: '문앞' }));
    db.rows.set(ROW_B, stored(ROW_B, { 받는사람: '박둘', 받는사람주소1: '부산2', 상품명: '사과', 수량: '2', 배송메시지: '경비실' }));
    const body = input([
      { rowId: ROW_A, expectedRevision: 1 },
      { rowId: ROW_B, expectedRevision: 1 },
    ]);
    const first = await commitCourierExport(db, 'user-a', body);
    expect(first.replayed).toBe(false);
    expect(first.pointsCharged).toBe(1000);
    expect(first.snapshot.rows.map((row) => row[0])).toEqual(['김하나', '박둘']);
    expect(first.snapshot.rows.map((row) => row[1])).toEqual(['서울1', '부산2']);
    const again = await commitCourierExport(db, 'user-a', body);
    expect(again.replayed).toBe(true);
    expect(again.snapshot.rows).toEqual(first.snapshot.rows);
    expect(db.charges).toBe(1);
    expect(db.exports.size).toBe(1);
    await expect(
      commitCourierExport(db, 'user-a', input([{ rowId: ROW_A, expectedRevision: 1 }], 'export-request-2')),
    ).rejects.toBeInstanceOf(OrderWorkspaceConflictError);
    expect(db.charges).toBe(1);
  });

  it('포인트가 부족하거나 개정이 다르면 주문과 차감 기록을 남기지 않는다', async () => {
    process.env.EXCLOAD_ORDER_WORKSPACE_KEY = Buffer.alloc(32, 7).toString('base64');
    const poor = new MemoryExport();
    poor.failCharge = true;
    poor.rows.set(ROW_A, stored(ROW_A, { 받는사람: '김하나', 상품명: '사과', 수량: '1' }));
    await expect(
      commitCourierExport(poor, 'user-a', input([{ rowId: ROW_A, expectedRevision: 1 }])),
    ).rejects.toBeInstanceOf(OrderExportPaymentError);
    expect(poor.exports.size).toBe(0);
    expect(poor.rows.get(ROW_A)?.deletedAt).toBeNull();

    const stale = new MemoryExport();
    stale.rows.set(ROW_A, stored(ROW_A, { 받는사람: '김하나', 상품명: '사과', 수량: '1' }));
    await expect(
      commitCourierExport(stale, 'user-a', input([{ rowId: ROW_A, expectedRevision: 4 }])),
    ).rejects.toBeInstanceOf(OrderWorkspaceConflictError);
    expect(stale.charges).toBe(0);
    expect(stale.exports.size).toBe(0);

    const historyFail = new MemoryExport();
    historyFail.failSave = true;
    historyFail.rows.set(ROW_A, stored(ROW_A, { 받는사람: '김하나', 상품명: '사과', 수량: '1' }));
    await expect(
      commitCourierExport(historyFail, 'user-a', input([{ rowId: ROW_A, expectedRevision: 1 }], 'export-history-fail')),
    ).rejects.toThrow('history-save-failed');
    expect(historyFail.charges).toBe(0);
    expect(historyFail.exports.size).toBe(0);
    expect(historyFail.rows.get(ROW_A)?.deletedAt).toBeNull();
    expect(historyFail.dispositions.size).toBe(0);
  });
});
