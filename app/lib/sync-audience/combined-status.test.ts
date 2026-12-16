import { describe, expect, it } from 'vitest';
import { combineSyncStatus } from '@/app/lib/sync-audience/combined-status';

describe('등록정보·주문 동기화  combined 상태', () => {
  it('한쪽이 저장 중이면 전체 완료로 표시하지 않는다', () => {
    expect(combineSyncStatus({
      settingsPhase: 'synced',
      orderPhase: 'saving',
      orderActive: true,
    }).label).toBe('자동 동기화 중');
  });

  it('대기 중인 주문 저장이 있으면 완료로 표시하지 않는다', () => {
    expect(combineSyncStatus({
      settingsPhase: 'synced',
      orderPhase: 'ready',
      orderActive: true,
      pendingChanges: 2,
    }).label).toBe('자동 동기화 중');
  });

  it('둘 다 정상일 때만 자동 동기화 완료다', () => {
    expect(combineSyncStatus({
      settingsPhase: 'synced',
      orderPhase: 'ready',
      orderActive: true,
    })).toMatchObject({ label: '자동 동기화 완료', showManualSync: false });
  });

  it('연결이 끊기면 다시 시도를 보여 준다', () => {
    expect(combineSyncStatus({
      settingsPhase: 'synced',
      orderPhase: 'offline',
      orderActive: true,
    })).toMatchObject({ label: '인터넷 연결 대기 중', showRetry: true });
  });

  it('등록정보만 실패해도 전체 완료로 표시하지 않는다', () => {
    expect(combineSyncStatus({
      settingsPhase: 'blocked',
      orderPhase: 'ready',
      orderActive: true,
    })).toMatchObject({ label: '동기화 실패 — 다시 시도', showRetry: true });
  });

  it('주문만 실패해도 전체 완료로 표시하지 않는다', () => {
    expect(combineSyncStatus({
      settingsPhase: 'synced',
      orderPhase: 'error',
      orderActive: true,
    })).toMatchObject({ label: '동기화 실패 — 다시 시도', showRetry: true });
  });

  it('출처가 불명확한 미전송 행이 있으면 완료로 표시하지 않는다', () => {
    expect(combineSyncStatus({
      settingsPhase: 'synced',
      orderPhase: 'ready',
      orderActive: true,
      unsharedCount: 2,
    })).toMatchObject({ label: '기기에만 저장된 항목이 있습니다' });
  });
});
