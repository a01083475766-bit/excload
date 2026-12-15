'use client';

/**
 * 서버 capability 결과를 클라이언트가 쓰기 전까지는 동기화 API를 호출하지 않는다.
 * NEXT_PUBLIC 마스터만으로 UI를 켜지 않는다.
 */

import type { SyncCapability } from '@/app/lib/sync-audience/capability';
import {
  isOrderExportClientEnabled,
  isOrderWorkspaceSyncClientEnabled,
} from '@/app/lib/order-workspace/flags';
import { isWorkspaceSettingsSyncClientEnabled } from '@/app/lib/workspace-settings/flags';

export type ClientSyncCapability = SyncCapability & {
  userId: string | null;
  ready: boolean;
};

export const EMPTY_CLIENT_SYNC_CAPABILITY: ClientSyncCapability = {
  userId: null,
  ready: false,
  audience: 'disabled',
  workspaceSettings: false,
  orderWorkspace: false,
  orderExport: false,
};

export function anySyncClientMasterEnabled(): boolean {
  return (
    isWorkspaceSettingsSyncClientEnabled() ||
    isOrderWorkspaceSyncClientEnabled() ||
    isOrderExportClientEnabled()
  );
}

export function applyClientMasters(capability: SyncCapability): SyncCapability {
  return {
    audience: capability.audience,
    workspaceSettings: capability.workspaceSettings && isWorkspaceSettingsSyncClientEnabled(),
    orderWorkspace: capability.orderWorkspace && isOrderWorkspaceSyncClientEnabled(),
    orderExport: capability.orderExport && isOrderExportClientEnabled(),
  };
}
