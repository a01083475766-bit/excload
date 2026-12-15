'use client';

import { useState, useSyncExternalStore } from 'react';
import { useSyncCapability } from '@/app/components/SyncCapabilityProvider';
import {
  getWorkspaceSettingsStatus,
  requestWorkspaceSettingsRefresh,
  resolveWorkspaceSettingConflict,
  subscribeWorkspaceSettingsStatus,
  type WorkspaceSyncPhase,
} from '@/app/lib/workspace-settings/sync-client';

const PHASE_LABEL: Record<WorkspaceSyncPhase, string> = {
  checking: '동기화 확인 중',
  synced: '동기화 완료',
  saving: '저장 중',
  'local-only': '기기에만 저장됨',
  conflict: '충돌 확인 필요',
  blocked: '일부 설정은 기기에만 저장됨',
};

export default function WorkspaceSettingsSyncBar() {
  const capability = useSyncCapability();
  const userId = capability.workspaceSettings ? capability.userId : null;
  const snapshot = useSyncExternalStore(
    subscribeWorkspaceSettingsStatus,
    getWorkspaceSettingsStatus,
    getWorkspaceSettingsStatus,
  );
  const [open, setOpen] = useState(false);

  if (!capability.ready || !capability.workspaceSettings || !userId) return null;

  const label = PHASE_LABEL[snapshot.phase];
  const blockedNote =
    snapshot.blockedKeys.length > 0 ? '용량이 크거나 주문 정보가 포함되었거나 형식이 다른 설정은 서버에 올리지 않았습니다.' : '';

  return (
    <div className="border-b border-zinc-200 bg-zinc-50 px-3 py-1 text-xs text-zinc-600">
      <div className="mx-auto flex max-w-[1200px] items-center gap-2">
        <span>{label}</span>
        {snapshot.notice ? <span className="text-zinc-500">{snapshot.notice}</span> : null}
        {blockedNote ? <span className="text-zinc-500">{blockedNote}</span> : null}
        <button
          type="button"
          className="border border-zinc-300 bg-white px-2 py-0.5 text-xs text-zinc-800"
          onClick={() => requestWorkspaceSettingsRefresh({ force: true })}
        >
          지금 동기화
        </button>
        {snapshot.phase === 'conflict' ? (
          <button
            type="button"
            className="border border-zinc-300 bg-white px-2 py-0.5 text-xs text-zinc-800"
            onClick={() => setOpen(true)}
          >
            확인
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="mx-auto mt-2 max-w-[1200px] border border-zinc-300 bg-white p-3 text-zinc-800">
          <p className="mb-2">양쪽 기기의 등록정보가 달라 어느 쪽도 덮어쓰지 않았습니다.</p>
          <ul className="space-y-2">
            {snapshot.conflicts.map((conflict) => (
              <li key={conflict.key} className="border border-zinc-200 p-2">
                <p className="mb-1 font-medium">{conflict.key}</p>
                <p className="mb-2 text-zinc-500">
                  {conflict.reason === 'remote-deleted'
                    ? '다른 기기에서 이 설정이 삭제되었습니다. 이 기기의 값은 그대로 두었습니다.'
                    : '같은 항목의 내용이 다릅니다. 선택하기 전에는 각 기기의 값을 유지합니다.'}
                </p>
                <div className="flex flex-wrap gap-1">
                  <button type="button" className="border border-zinc-300 bg-white px-2 py-1" onClick={() => void resolveWorkspaceSettingConflict(userId, conflict.key, 'local')}>
                    이 기기 값 유지
                  </button>
                  <button type="button" className="border border-zinc-300 bg-white px-2 py-1" onClick={() => void resolveWorkspaceSettingConflict(userId, conflict.key, 'remote')}>
                    다른 기기 값 사용
                  </button>
                  {conflict.reason === 'different' ? (
                    <button type="button" className="border border-blue-600 bg-blue-600 px-2 py-1 text-white" onClick={() => void resolveWorkspaceSettingConflict(userId, conflict.key, 'merge-local')}>
                      합치기
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          <button type="button" className="mt-2 border border-zinc-300 bg-white px-2 py-1" onClick={() => setOpen(false)}>
            닫기
          </button>
        </div>
      ) : null}
    </div>
  );
}
