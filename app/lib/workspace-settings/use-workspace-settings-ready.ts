'use client';

import { useEffect, useState } from 'react';
import { useSyncCapability } from '@/app/components/SyncCapabilityProvider';
import {
  isWorkspaceSettingsHydrated,
  waitForWorkspaceSettingsHydration,
} from '@/app/lib/workspace-settings/sync-client';

/** 동기화가 꺼져 있으면 바로 true. 켜져 있으면 첫 서버 비교가 끝난 뒤에 true. */
export function useWorkspaceSettingsReady(userId: string | null): boolean {
  const capability = useSyncCapability();
  const enabled = capability.ready && capability.workspaceSettings && Boolean(userId);
  const [ready, setReady] = useState(() => !enabled);

  useEffect(() => {
    if (!capability.ready) {
      setReady(false);
      return;
    }
    if (!enabled || !userId) {
      setReady(true);
      return;
    }
    let cancelled = false;
    setReady(isWorkspaceSettingsHydrated(userId));
    void waitForWorkspaceSettingsHydration(userId).then(() => {
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [capability.ready, enabled, userId]);

  return ready;
}
