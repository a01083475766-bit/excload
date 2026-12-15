import { afterEach, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();
const events: Array<{ type: string; detail?: { keys?: string[] } }> = [];

vi.stubGlobal('localStorage', {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storage.set(key, value);
  },
  removeItem: (key: string) => {
    storage.delete(key);
  },
  clear: () => storage.clear(),
});
vi.stubGlobal('sessionStorage', {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
});
vi.stubGlobal('window', {
  addEventListener: () => undefined,
  dispatchEvent: (event: { type: string; detail?: { keys?: string[] } }) => {
    events.push(event);
    return true;
  },
});
vi.stubGlobal('document', { addEventListener: () => undefined });

import {
  getWorkspaceSettingsStatus,
  noteLocalWorkspaceSettingEdited,
  resetWorkspaceSettingsHydration,
  resolveWorkspaceSettingConflict,
  setWorkspaceSettingsClientAllowed,
  waitForWorkspaceSettingsHydration,
  WORKSPACE_SETTINGS_APPLIED_EVENT,
} from '@/app/lib/workspace-settings/sync-client';

afterEach(() => {
  storage.clear();
  events.length = 0;
  resetWorkspaceSettingsHydration();
  setWorkspaceSettingsClientAllowed(false);
  delete process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED;
});

describe('workspace settings sync client', () => {
  it('서버 오류가 나도 기존 로컬 값을 지우지 않고 기기에만 저장됨으로 표시한다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    storage.set('recent_excel_formats_v1:user-1', JSON.stringify([{ id: 'a', columnOrder: ['상품명'] }]));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('error', { status: 500 })));

    await waitForWorkspaceSettingsHydration('user-1', true);

    expect(storage.get('recent_excel_formats_v1:user-1')).toBe(
      JSON.stringify([{ id: 'a', columnOrder: ['상품명'] }]),
    );
    expect(getWorkspaceSettingsStatus().phase).toBe('local-only');
  });

  it('로그아웃 이후 도착한 이전 계정 응답은 저장하지 않는다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    let release: (value: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal('fetch', vi.fn(() => pending));

    const hydration = waitForWorkspaceSettingsHydration('user-a', true);
    resetWorkspaceSettingsHydration();
    release(
      Response.json({
        settings: [
          {
            key: 'recent_excel_formats_v1',
            revision: 1,
            deletedAt: null,
            payloadHash: null,
            payload: [{ id: 'a-only', columnOrder: ['상품명'], displayName: 'A전용양식' }],
          },
        ],
      }),
    );
    await hydration;

    expect(storage.get('recent_excel_formats_v1:user-a') ?? '').not.toContain('A전용양식');
    expect(getWorkspaceSettingsStatus().phase).toBe('checking');
  });

  it('서버 값을 로컬에 쓰고 화면 갱신 이벤트를 보낸다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          settings: [
            {
              key: 'logistics_product_column_code_maps_v1',
              revision: 2,
              deletedAt: null,
              payloadHash: null,
              payload: { 상품코드: { 사과: 'A1' } },
            },
            {
              key: 'logistics_simple_column_code_maps_v1',
              revision: 1,
              deletedAt: null,
              payloadHash: null,
              payload: { 옵션: { 빨강: 'RED' } },
            },
          ],
        }),
      ),
    );

    await waitForWorkspaceSettingsHydration('user-1', true);

    expect(storage.get('logistics_product_column_code_maps_v1_user-1')).toBe(
      JSON.stringify({ 상품코드: { 사과: 'A1' } }),
    );
    expect(storage.get('logistics_simple_column_code_maps_v1_user-1')).toBe(
      JSON.stringify({ 옵션: { 빨강: 'RED' } }),
    );
    expect(events.some((event) => event.type === WORKSPACE_SETTINGS_APPLIED_EVENT)).toBe(true);
    expect(getWorkspaceSettingsStatus().phase).toBe('synced');
  });

  it('같은 양식이 다르면 로컬을 유지하고 충돌 확인 필요로 표시한다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    const local = [{ id: 'a', columnOrder: ['이 기기'] }];
    storage.set('recent_excel_formats_v1:user-1', JSON.stringify(local));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          settings: [
            {
              key: 'recent_excel_formats_v1',
              revision: 4,
              deletedAt: null,
              payloadHash: null,
              payload: [{ id: 'a', columnOrder: ['다른 기기'] }],
            },
          ],
        }),
      ),
    );

    await waitForWorkspaceSettingsHydration('user-1', true);

    expect(storage.get('recent_excel_formats_v1:user-1')).toBe(JSON.stringify(local));
    expect(getWorkspaceSettingsStatus().phase).toBe('conflict');
  });

  it('동기화 스위치가 꺼져 있으면 서버를 호출하지 않는다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'false';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    storage.set('recent_excel_formats_v1:user-1', '[{"id":"a","columnOrder":["상품명"]}]');

    await waitForWorkspaceSettingsHydration('user-1', true);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(storage.get('recent_excel_formats_v1:user-1')).toBe('[{"id":"a","columnOrder":["상품명"]}]');
  });

  it('409가 나도 로컬 값을 지우지 않고 충돌로 표시한다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    const local = [{ id: 'a', columnOrder: ['이 기기'] }];
    storage.set('recent_excel_formats_v1:user-1', JSON.stringify(local));
    let gets = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { method?: string }) => {
        if (init?.method === 'PUT') {
          return Response.json({ error: 'conflict' }, { status: 409 });
        }
        gets += 1;
        if (gets === 1) return Response.json({ settings: [] });
        return Response.json({
          settings: [
            {
              key: 'recent_excel_formats_v1',
              revision: 1,
              deletedAt: null,
              payload: [{ id: 'a', columnOrder: ['다른 기기'] }],
            },
          ],
        });
      }),
    );

    await waitForWorkspaceSettingsHydration('user-1', true);

    expect(storage.get('recent_excel_formats_v1:user-1')).toBe(JSON.stringify(local));
    expect(getWorkspaceSettingsStatus().phase).toBe('conflict');
  });

  it('상품코드 자동 적용은 서버 값으로 바꾸지 않고 다른 기기로 올리지 않는다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    const localAuto = { 상품명: { enabled: false, kind: 'simple' } };
    storage.set('logistics_column_auto_apply_v1_user-1', JSON.stringify(localAuto));
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      Response.json({
        settings: [
          {
            key: 'logistics_column_auto_apply_v1',
            revision: 3,
            deletedAt: null,
            payload: { 상품명: { enabled: true, kind: 'product' } },
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await waitForWorkspaceSettingsHydration('user-1', true);
    noteLocalWorkspaceSettingEdited('logistics_column_auto_apply_v1', 'user-1');

    expect(storage.get('logistics_column_auto_apply_v1_user-1')).toBe(JSON.stringify(localAuto));
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).not.toContain(
      expect.stringContaining('logistics_column_auto_apply_v1'),
    );
  });

  it('다른 기기 값을 선택하면 그 값을 이 기기에 쓰고 다시 올리지 않는다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    storage.set(
      'recent_excel_formats_v1:user-1',
      JSON.stringify([{ id: 'same', columnOrder: ['이 기기'] }]),
    );
    const fetchMock = vi.fn(async () =>
      Response.json({
        settings: [
          {
            key: 'recent_excel_formats_v1',
            revision: 2,
            deletedAt: null,
            payload: [{ id: 'same', columnOrder: ['다른 기기'] }],
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await waitForWorkspaceSettingsHydration('user-1', true);
    expect(getWorkspaceSettingsStatus().phase).toBe('conflict');
    const callsBefore = fetchMock.mock.calls.length;
    await resolveWorkspaceSettingConflict('user-1', 'recent_excel_formats_v1', 'remote');

    expect(JSON.parse(storage.get('recent_excel_formats_v1:user-1') ?? '[]')).toEqual([
      { id: 'same', columnOrder: ['다른 기기'] },
    ]);
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(getWorkspaceSettingsStatus().phase).toBe('synced');
  });

  it('합치기는 같은 양식의 이 기기 값과 상대 기기에만 있는 양식을 함께 남긴다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    storage.set(
      'recent_excel_formats_v1:user-1',
      JSON.stringify([
        { id: 'same', columnOrder: ['이 기기'] },
        { id: 'only-local', columnOrder: ['수량'] },
      ]),
    );
    const fetchMock = vi.fn(async (_url: string, init?: { method?: string }) => {
      if (init?.method === 'PUT') return Response.json({ setting: { revision: 3 } });
      return Response.json({
        settings: [
          {
            key: 'recent_excel_formats_v1',
            revision: 2,
            deletedAt: null,
            payload: [
              { id: 'same', columnOrder: ['다른 기기'] },
              { id: 'only-remote', columnOrder: ['상품명'] },
            ],
          },
        ],
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    await waitForWorkspaceSettingsHydration('user-1', true);
    await resolveWorkspaceSettingConflict('user-1', 'recent_excel_formats_v1', 'merge-local');
    const saved = JSON.parse(storage.get('recent_excel_formats_v1:user-1') ?? '[]') as Array<{
      id: string;
      columnOrder: string[];
    }>;

    expect(saved.find((item) => item.id === 'same')?.columnOrder).toEqual(['이 기기']);
    expect(saved.map((item) => item.id).sort()).toEqual(['only-local', 'only-remote', 'same']);
    expect(fetchMock.mock.calls.some((call) => call[1]?.method === 'PUT')).toBe(true);
    expect(getWorkspaceSettingsStatus().phase).toBe('synced');
  });

  it('삭제보다 이후인 수정은 충돌로 남고 다른 기기 값을 고르면 양식이 사라진다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    storage.set(
      'recent_excel_formats_v1:user-1',
      JSON.stringify([{ id: 'fmt', columnOrder: ['수정값'], createdAt: '2026-03-01T00:00:00.000Z' }]),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          settings: [
            {
              key: 'recent_excel_formats_v1',
              revision: 4,
              deletedAt: null,
              payload: {
                items: [],
                tombstones: [{ id: 'fmt', deletedAt: '2026-02-01T00:00:00.000Z' }],
              },
            },
          ],
        }),
      ),
    );

    await waitForWorkspaceSettingsHydration('user-1', true);
    expect(getWorkspaceSettingsStatus().phase).toBe('conflict');
    expect(storage.get('recent_excel_formats_v1:user-1')).toContain('수정값');
    await resolveWorkspaceSettingConflict('user-1', 'recent_excel_formats_v1', 'remote');
    expect(storage.get('recent_excel_formats_v1:user-1') ?? '[]').not.toContain('수정값');
  });

  it('이 기기 값을 올리는 중 상대가 다시 고치면 로컬 값을 유지한 채 충돌로 남긴다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    const local = [{ id: 'same', columnOrder: ['이 기기'] }];
    storage.set('recent_excel_formats_v1:user-1', JSON.stringify(local));
    let sawPut = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { method?: string }) => {
        if (init?.method === 'PUT') {
          sawPut = true;
          return Response.json({ error: 'conflict' }, { status: 409 });
        }
        return Response.json({
          settings: [
            {
              key: 'recent_excel_formats_v1',
              revision: sawPut ? 3 : 1,
              deletedAt: null,
              payload: [{ id: 'same', columnOrder: [sawPut ? '세 번째 값' : '다른 기기'] }],
            },
          ],
        });
      }),
    );

    await waitForWorkspaceSettingsHydration('user-1', true);
    await resolveWorkspaceSettingConflict('user-1', 'recent_excel_formats_v1', 'local');

    expect(storage.get('recent_excel_formats_v1:user-1')).toBe(JSON.stringify(local));
    expect(getWorkspaceSettingsStatus().phase).toBe('conflict');
    expect(JSON.stringify(getWorkspaceSettingsStatus().conflicts)).toContain('세 번째 값');
  });

  it('연결이 끊겼다가 돌아오면 로컬 값을 유지한 뒤 다시 올린다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    const local = [{ id: 'a', columnOrder: ['오프라인'] }];
    storage.set('recent_excel_formats_v1:user-1', JSON.stringify(local));
    let online = false;
    const fetchMock = vi.fn(async (_url: string, init?: { method?: string }) => {
      if (!online) throw new Error('offline');
      if (init?.method === 'PUT') return Response.json({ setting: { revision: 1 } });
      return Response.json({ settings: [] });
    });
    vi.stubGlobal('fetch', fetchMock);

    await waitForWorkspaceSettingsHydration('user-1', true);
    expect(storage.get('recent_excel_formats_v1:user-1')).toBe(JSON.stringify(local));
    expect(getWorkspaceSettingsStatus().phase).toBe('local-only');

    online = true;
    await waitForWorkspaceSettingsHydration('user-1', true);

    expect(storage.get('recent_excel_formats_v1:user-1')).toBe(JSON.stringify(local));
    expect(fetchMock.mock.calls.some((call) => call[1]?.method === 'PUT')).toBe(true);
    expect(getWorkspaceSettingsStatus().phase).toBe('synced');
  });

  it('서버가 500을 돌려도 로컬 값을 유지하고 복구되면 다시 올린다', async () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    setWorkspaceSettingsClientAllowed(true);
    const local = [{ id: 'a', columnOrder: ['오류전'] }];
    storage.set('recent_excel_formats_v1:user-1', JSON.stringify(local));
    let recovered = false;
    const fetchMock = vi.fn(async (_url: string, init?: { method?: string }) => {
      if (!recovered) return new Response('error', { status: 500 });
      if (init?.method === 'PUT') return Response.json({ setting: { revision: 1 } });
      return Response.json({ settings: [] });
    });
    vi.stubGlobal('fetch', fetchMock);

    await waitForWorkspaceSettingsHydration('user-1', true);
    expect(storage.get('recent_excel_formats_v1:user-1')).toBe(JSON.stringify(local));
    expect(getWorkspaceSettingsStatus().phase).toBe('local-only');

    recovered = true;
    await waitForWorkspaceSettingsHydration('user-1', true);
    expect(storage.get('recent_excel_formats_v1:user-1')).toBe(JSON.stringify(local));
    expect(fetchMock.mock.calls.some((call) => call[1]?.method === 'PUT')).toBe(true);
    expect(getWorkspaceSettingsStatus().phase).toBe('synced');
  });
});
