import { afterEach, describe, expect, it } from 'vitest';
import { applyClientMasters, anySyncClientMasterEnabled } from '@/app/lib/sync-audience/client-gate';
import type { SyncCapability } from '@/app/lib/sync-audience/capability';

const ENABLED: SyncCapability = {
  audience: 'pilot',
  workspaceSettings: true,
  orderWorkspace: true,
  orderExport: true,
};

afterEach(() => {
  delete process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED;
  delete process.env.NEXT_PUBLIC_ORDER_WORKSPACE_SYNC_ENABLED;
  delete process.env.NEXT_PUBLIC_ORDER_EXPORT_ENABLED;
});

describe('클라이언트 동기화 마스터', () => {
  it('동기화 OFF면 서버가 허용해도 클라이언트 기능을 켜지 않는다', () => {
    expect(anySyncClientMasterEnabled()).toBe(false);
    expect(applyClientMasters(ENABLED)).toEqual({
      audience: 'pilot',
      workspaceSettings: false,
      orderWorkspace: false,
      orderExport: false,
    });
  });

  it('pilot 스위치를 켜면 허용된 클라이언트 기능을 연다', () => {
    process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    process.env.NEXT_PUBLIC_ORDER_WORKSPACE_SYNC_ENABLED = 'true';
    process.env.NEXT_PUBLIC_ORDER_EXPORT_ENABLED = 'true';
    expect(anySyncClientMasterEnabled()).toBe(true);
    expect(applyClientMasters(ENABLED)).toEqual(ENABLED);
  });
});
