import { describe, expect, it } from 'vitest';
import { DEVICE_LOCAL_SETTING_KEYS, isWorkspaceSettingKey } from '@/app/lib/workspace-settings/constants';
import { planSettingSync } from '@/app/lib/workspace-settings/merge';

describe('planSettingSync', () => {
  it('양쪽 양식이 다르면 어느 쪽도 덮어쓰지 않는다', () => {
    const plan = planSettingSync({
      key: 'recent_excel_formats_v1',
      localRaw: JSON.stringify([{ id: 'a', columnOrder: ['받는사람'] }]),
      remote: {
        payload: [{ id: 'a', columnOrder: ['수취인'] }],
        deletedAt: null,
        payloadHash: null,
        revision: 3,
      },
      skipDownload: false,
    });
    expect(plan.action).toBe('conflict');
  });

  it('서로 다른 양식 ID는 합친다', () => {
    const plan = planSettingSync({
      key: 'recent_excel_formats_v1',
      localRaw: JSON.stringify([{ id: 'local', columnOrder: ['상품명'] }]),
      remote: {
        payload: [{ id: 'remote', columnOrder: ['수량'] }],
        deletedAt: null,
        payloadHash: null,
        revision: 1,
      },
      skipDownload: false,
    });
    expect(plan.action).toBe('upload');
    if (plan.action === 'upload') {
      expect(plan.payload).toEqual([
        { id: 'local', columnOrder: ['상품명'] },
        { id: 'remote', columnOrder: ['수량'] },
      ]);
    }
  });

  it('최근 사용 순서만 다르면 저장하지 않는다', () => {
    const plan = planSettingSync({
      key: 'recent_excel_formats_v1',
      localRaw: JSON.stringify([
        { id: 'b', columnOrder: ['수량'] },
        { id: 'a', columnOrder: ['상품명'] },
      ]),
      remote: {
        payload: [
          { id: 'a', columnOrder: ['상품명'] },
          { id: 'b', columnOrder: ['수량'] },
        ],
        deletedAt: null,
        payloadHash: null,
        revision: 2,
      },
      skipDownload: false,
    });
    expect(plan.action).toBe('noop');
  });

  it('삭제 기록이 있는 오래된 양식은 다시 살리지 않는다', () => {
    const plan = planSettingSync({
      key: 'recent_excel_formats_v1',
      localRaw: JSON.stringify([
        { id: 'keep', columnOrder: ['상품명'], createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'gone', columnOrder: ['수량'], createdAt: '2026-01-01T00:00:00.000Z' },
      ]),
      remote: {
        payload: {
          items: [{ id: 'keep', columnOrder: ['상품명'], createdAt: '2026-01-01T00:00:00.000Z' }],
          tombstones: [{ id: 'gone', deletedAt: '2026-02-01T00:00:00.000Z' }],
        },
        deletedAt: null,
        payloadHash: null,
        revision: 3,
      },
      skipDownload: false,
    });
    expect(plan.action).toBe('download');
    if (plan.action === 'download') {
      expect(plan.localItems).toEqual([
        { id: 'keep', columnOrder: ['상품명'], createdAt: '2026-01-01T00:00:00.000Z' },
      ]);
      expect(plan.tombstones).toEqual([{ id: 'gone', deletedAt: '2026-02-01T00:00:00.000Z' }]);
    }
  });

  it('빈 목록은 원격 양식을 지우지 않는다', () => {
    const plan = planSettingSync({
      key: 'recent_excel_formats_v1',
      localRaw: '[]',
      remote: {
        payload: [{ id: 'keep', columnOrder: ['상품명'] }],
        deletedAt: null,
        payloadHash: null,
        revision: 2,
      },
      skipDownload: false,
    });
    expect(plan.action).toBe('download');
  });

  it('삭제보다 나중에 다시 등록한 양식은 충돌로 남긴다', () => {
    const plan = planSettingSync({
      key: 'recent_excel_formats_v1',
      localRaw: JSON.stringify([
        { id: 'fmt', columnOrder: ['새양식'], createdAt: '2026-03-01T00:00:00.000Z' },
      ]),
      localTombstones: [{ id: 'fmt', deletedAt: '2026-02-01T00:00:00.000Z' }],
      remote: {
        payload: {
          items: [],
          tombstones: [{ id: 'fmt', deletedAt: '2026-02-01T00:00:00.000Z' }],
        },
        deletedAt: null,
        payloadHash: null,
        revision: 4,
      },
      skipDownload: false,
    });
    expect(plan.action).toBe('conflict');
  });

  it('같은 매핑 값이 다르면 어느 쪽도 덮어쓰지 않는다', () => {
    const plan = planSettingSync({
      key: 'logistics_product_column_code_maps_v1',
      localRaw: JSON.stringify({ 상품코드: { 사과: 'A' } }),
      remote: {
        payload: { 상품코드: { 사과: 'B' } },
        deletedAt: null,
        payloadHash: null,
        revision: 2,
      },
      skipDownload: true,
    });
    expect(plan.action).toBe('conflict');
  });

  it('삭제된 설정과 같은 로컬 값은 자동으로 다시 올리지 않는다', () => {
    const plan = planSettingSync({
      key: 'logistics_product_column_code_maps_v1',
      localRaw: JSON.stringify({ 상품코드: { 사과: 'A' } }),
      remote: {
        payload: null,
        deletedAt: '2026-12-01T00:00:00.000Z',
        payloadHash: 'abc',
        revision: 4,
      },
      skipDownload: false,
    });
    expect(plan).toMatchObject({ action: 'conflict', reason: 'remote-deleted' });
  });

  it('기기별 선택 키는 동기화 허용 목록에 없다', () => {
    for (const key of DEVICE_LOCAL_SETTING_KEYS) {
      expect(isWorkspaceSettingKey(key)).toBe(false);
    }
  });
});
