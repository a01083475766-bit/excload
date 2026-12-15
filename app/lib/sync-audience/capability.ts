import { isUserInSyncAudience, readSyncAudienceMode, type SyncAudienceUser } from '@/app/lib/sync-audience/audience';
import {
  isOrderExportServerEnabled,
  isOrderWorkspaceSyncServerEnabled,
} from '@/app/lib/order-workspace/flags';
import { isWorkspaceSettingsSyncServerEnabled } from '@/app/lib/workspace-settings/flags';

export type SyncCapability = {
  audience: ReturnType<typeof readSyncAudienceMode>;
  workspaceSettings: boolean;
  orderWorkspace: boolean;
  orderExport: boolean;
};

export function syncCapabilityForUser(
  user: SyncAudienceUser,
  env: Record<string, string | undefined> = process.env,
): SyncCapability {
  const audience = readSyncAudienceMode(env);
  const allowed = isUserInSyncAudience(user, env);
  const workspaceSettings = allowed && isWorkspaceSettingsSyncServerEnabled();
  const orderWorkspace = allowed && isOrderWorkspaceSyncServerEnabled();
  const orderExport = allowed && isOrderExportServerEnabled();
  return {
    audience,
    workspaceSettings,
    orderWorkspace,
    orderExport,
  };
}

export function emptySyncCapability(
  env: Record<string, string | undefined> = process.env,
): SyncCapability {
  return {
    audience: readSyncAudienceMode(env),
    workspaceSettings: false,
    orderWorkspace: false,
    orderExport: false,
  };
}
