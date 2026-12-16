import type { WorkspaceSyncPhase } from '@/app/lib/workspace-settings/sync-client';
import type { SyncPhase } from '@/app/lib/order-workspace/persist';

export type CombinedSyncKind =
  | 'checking'
  | 'saving'
  | 'ready'
  | 'offline'
  | 'failed'
  | 'conflict'
  | 'local-only'
  | 'need-template';

export type CombinedSyncView = {
  kind: CombinedSyncKind;
  label: string;
  showManualSync: boolean;
  showRetry: boolean;
};

function settingsBusy(phase: WorkspaceSyncPhase): boolean {
  return phase === 'checking' || phase === 'saving';
}

function orderBusy(phase: SyncPhase | null): boolean {
  return phase === 'checking' || phase === 'saving';
}

export function combineSyncStatus(input: {
  settingsPhase: WorkspaceSyncPhase;
  orderPhase: SyncPhase | null;
  orderActive: boolean;
  pendingChanges?: number;
  unsharedCount?: number;
}): CombinedSyncView {
  const orderPhase = input.orderActive ? input.orderPhase : null;
  const pending = input.orderActive && (input.pendingChanges ?? 0) > 0;
  const unshared = input.orderActive && (input.unsharedCount ?? 0) > 0;
  if (input.settingsPhase === 'conflict' || orderPhase === 'conflict') {
    return { kind: 'conflict', label: '주문 충돌 확인 필요', showManualSync: false, showRetry: false };
  }
  if (input.settingsPhase === 'local-only' || orderPhase === 'local-only' || unshared) {
    return { kind: 'local-only', label: '기기에만 저장된 항목이 있습니다', showManualSync: false, showRetry: false };
  }
  if (orderPhase === 'need-template') {
    return { kind: 'need-template', label: '양식 선택 필요', showManualSync: false, showRetry: false };
  }
  if (input.settingsPhase === 'blocked' || orderPhase === 'error') {
    return { kind: 'failed', label: '동기화 실패 — 다시 시도', showManualSync: false, showRetry: true };
  }
  if (orderPhase === 'offline') {
    return { kind: 'offline', label: '인터넷 연결 대기 중', showManualSync: false, showRetry: true };
  }
  if (pending || settingsBusy(input.settingsPhase) || orderBusy(orderPhase) || (input.orderActive && orderPhase == null)) {
    return { kind: 'saving', label: '자동 동기화 중', showManualSync: false, showRetry: false };
  }
  return { kind: 'ready', label: '자동 동기화 완료', showManualSync: false, showRetry: false };
}
