import { describe, expect, it } from 'vitest';
import {
  canAutoAdoptLocalOrders,
  countUnsharedPreviewRows,
  planOrderOutboxChanges,
} from '@/app/lib/order-workspace/outbox-plan';

describe('주문 동기화 대기열', () => {
  it('스냅샷이 있는 신규 행만 서버 추가로 계획한다', () => {
    const planned = planOrderOutboxChanges({
      previewRows: [{ rowId: 'a' }, { rowId: 'b' }, { rowId: 'c' }],
      snapshots: { a: { 받는사람: 'A' }, b: { 받는사람: 'B' } },
      customColumns: {},
      linked: ['a'],
      serverIds: ['a'],
      outbox: [],
      revisions: { a: 1 },
      hashes: { a: '{"받는사람":"A"}' },
      editingRowId: null,
      generation: 1,
      issuedAt: '2026-12-16T00:00:00.000Z',
      nextRequestId: (() => {
        let n = 0;
        return () => `req-${++n}`;
      })(),
    });
    expect(planned).toHaveLength(1);
    expect(planned[0]?.operation).toBe('append');
    expect(planned[0]?.rows[0]?.rowId).toBe('b');
  });

  it('출처가 불명확한 행은 자동 공유 대상으로 보지 않는다', () => {
    expect(canAutoAdoptLocalOrders({
      previewIds: ['a', 'b'],
      snapshots: { a: { 받는사람: 'A' } },
    })).toBe(false);
    expect(canAutoAdoptLocalOrders({
      previewIds: ['a'],
      snapshots: { a: { 받는사람: 'A' } },
    })).toBe(true);
  });

  it('출처가 불명확한 행은 미전송 건수로 남기고 자동 공유하지 않는다', () => {
    expect(countUnsharedPreviewRows({
      previewIds: ['a', 'b'],
      snapshots: { a: { 받는사람: 'A' } },
    })).toBe(1);
  });

  it('연속으로 추가한 신규 행을 빠뜨리지 않는다', () => {
    const planned = planOrderOutboxChanges({
      previewRows: [{ rowId: 'a' }, { rowId: 'b' }, { rowId: 'c' }, { rowId: 'd' }],
      snapshots: {
        a: { 받는사람: 'A' },
        b: { 받는사람: 'B' },
        c: { 받는사람: 'C' },
        d: { 받는사람: 'D' },
      },
      customColumns: {},
      linked: ['a', 'b'],
      serverIds: ['a', 'b'],
      outbox: [],
      revisions: { a: 1, b: 1 },
      hashes: { a: '{"받는사람":"A"}', b: '{"받는사람":"B"}' },
      editingRowId: null,
      generation: 1,
      issuedAt: '2026-12-16T00:00:00.000Z',
      nextRequestId: (() => {
        let n = 0;
        return () => `req-${++n}`;
      })(),
    });
    expect(planned.map((item) => item.rows[0]?.rowId)).toEqual(['c', 'd']);
  });

  it('편집 중인 행은 수정 대기에 넣지 않는다', () => {
    const planned = planOrderOutboxChanges({
      previewRows: [{ rowId: 'a' }],
      snapshots: { a: { 받는사람: '수정중' } },
      customColumns: {},
      linked: ['a'],
      serverIds: ['a'],
      outbox: [],
      revisions: { a: 1 },
      hashes: { a: '{"받는사람":"A"}' },
      editingRowId: 'a',
      generation: 1,
      issuedAt: '2026-12-16T00:00:00.000Z',
      nextRequestId: () => 'edit-hold',
    });
    expect(planned).toEqual([]);
  });

  it('서버에 이미 있는 행은 다시 추가하지 않는다', () => {
    const planned = planOrderOutboxChanges({
      previewRows: [{ rowId: 'server-row' }, { rowId: 'new-row' }],
      snapshots: {
        'server-row': { 받는사람: '기존' },
        'new-row': { 받는사람: '신규' },
      },
      customColumns: {},
      linked: ['server-row'],
      serverIds: ['server-row'],
      outbox: [],
      revisions: { 'server-row': 1 },
      hashes: { 'server-row': '{"받는사람":"기존"}' },
      editingRowId: null,
      generation: 1,
      issuedAt: '2026-12-16T00:00:00.000Z',
      nextRequestId: () => 'once',
    });
    expect(planned).toHaveLength(1);
    expect(planned[0]?.rows[0]?.rowId).toBe('new-row');
  });

  it('미리보기에서 빠진 연결 행은 삭제로 계획한다', () => {
    const planned = planOrderOutboxChanges({
      previewRows: [{ rowId: 'a' }],
      snapshots: { a: { 받는사람: 'A' } },
      customColumns: {},
      linked: ['a', 'b'],
      serverIds: ['a', 'b'],
      outbox: [],
      revisions: { a: 1, b: 1 },
      hashes: {},
      editingRowId: null,
      generation: 1,
      issuedAt: '2026-12-16T00:00:00.000Z',
      nextRequestId: () => 'del-1',
    });
    expect(planned.some((item) => item.operation === 'delete' && item.rows[0]?.rowId === 'b')).toBe(true);
  });
});
