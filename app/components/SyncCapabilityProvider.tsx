'use client';

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useSession } from 'next-auth/react';
import type { SyncCapability } from '@/app/lib/sync-audience/capability';
import {
  applyClientMasters,
  anySyncClientMasterEnabled,
  EMPTY_CLIENT_SYNC_CAPABILITY,
  type ClientSyncCapability,
} from '@/app/lib/sync-audience/client-gate';
import { setWorkspaceSettingsClientAllowed } from '@/app/lib/workspace-settings/sync-client';

const SyncCapabilityContext = createContext<ClientSyncCapability>(EMPTY_CLIENT_SYNC_CAPABILITY);

export function SyncCapabilityProvider({ children }: { children: ReactNode }) {
  const { data: session, status } = useSession();
  const userId = status === 'authenticated' ? session?.user?.id ?? null : null;
  const [capability, setCapability] = useState<ClientSyncCapability>(EMPTY_CLIENT_SYNC_CAPABILITY);
  const requestRef = useRef(0);

  useEffect(() => {
    const requestId = ++requestRef.current;
    if (status === 'loading') {
      setCapability(EMPTY_CLIENT_SYNC_CAPABILITY);
      setWorkspaceSettingsClientAllowed(false);
      return;
    }
    if (!userId || status !== 'authenticated') {
      setCapability({
        ...EMPTY_CLIENT_SYNC_CAPABILITY,
        ready: true,
        userId: null,
      });
      setWorkspaceSettingsClientAllowed(false);
      return;
    }
    if (!anySyncClientMasterEnabled()) {
      setCapability({
        userId,
        ready: true,
        audience: 'disabled',
        workspaceSettings: false,
        orderWorkspace: false,
        orderExport: false,
      });
      setWorkspaceSettingsClientAllowed(false);
      return;
    }

    setCapability((prev) => ({ ...prev, ready: false, userId }));
    setWorkspaceSettingsClientAllowed(false);
    let cancelled = false;
    void fetch('/api/user/sync-capability', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as SyncCapability & { userId?: string };
      })
      .then((body) => {
        if (cancelled || requestRef.current !== requestId) return;
        if (!body || (body.userId && body.userId !== userId)) {
          setCapability({
            userId,
            ready: true,
            audience: 'disabled',
            workspaceSettings: false,
            orderWorkspace: false,
            orderExport: false,
          });
          setWorkspaceSettingsClientAllowed(false);
          return;
        }
        const gated = applyClientMasters(body);
        setCapability({
          userId,
          ready: true,
          ...gated,
        });
        setWorkspaceSettingsClientAllowed(gated.workspaceSettings);
      })
      .catch(() => {
        if (cancelled || requestRef.current !== requestId) return;
        setCapability({
          userId,
          ready: true,
          audience: 'disabled',
          workspaceSettings: false,
          orderWorkspace: false,
          orderExport: false,
        });
        setWorkspaceSettingsClientAllowed(false);
      });

    return () => {
      cancelled = true;
    };
  }, [status, userId]);

  const value = useMemo(() => capability, [capability]);
  return <SyncCapabilityContext.Provider value={value}>{children}</SyncCapabilityContext.Provider>;
}

export function useSyncCapability(): ClientSyncCapability {
  return useContext(SyncCapabilityContext);
}
