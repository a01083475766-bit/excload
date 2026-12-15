import { afterEach, describe, expect, it } from 'vitest';
import {
  isUserInSyncAudience,
  readSyncAudienceMode,
} from '@/app/lib/sync-audience/audience';
import { syncCapabilityForUser } from '@/app/lib/sync-audience/capability';

const USER_A = { id: 'user-a', email: 'a@localhost.invalid' };
const USER_B = { id: 'user-b', email: 'b@localhost.invalid' };

afterEach(() => {
  delete process.env.EXCLOAD_SYNC_AUDIENCE;
  delete process.env.EXCLOAD_SYNC_PILOT_USER_IDS;
  delete process.env.EXCLOAD_SYNC_PILOT_EMAILS;
  delete process.env.WORKSPACE_SETTINGS_SYNC_ENABLED;
  delete process.env.ORDER_WORKSPACE_SYNC_ENABLED;
  delete process.env.ORDER_EXPORT_ENABLED;
});

describe('sync audience', () => {
  it('기본과 잘못된 값은 disabled이다', () => {
    expect(readSyncAudienceMode({})).toBe('disabled');
    expect(readSyncAudienceMode({ EXCLOAD_SYNC_AUDIENCE: 'everyone' })).toBe('disabled');
    expect(isUserInSyncAudience(USER_A, {})).toBe(false);
  });

  it('pilot에서 목록이 비면 모두 막는다', () => {
    const env = { EXCLOAD_SYNC_AUDIENCE: 'pilot' };
    expect(isUserInSyncAudience(USER_A, env)).toBe(false);
  });

  it('pilot은 사용자 ID를 우선하고 이메일은 보조로만 본다', () => {
    expect(
      isUserInSyncAudience(USER_A, {
        EXCLOAD_SYNC_AUDIENCE: 'pilot',
        EXCLOAD_SYNC_PILOT_USER_IDS: 'user-a',
      }),
    ).toBe(true);
    expect(
      isUserInSyncAudience(USER_B, {
        EXCLOAD_SYNC_AUDIENCE: 'pilot',
        EXCLOAD_SYNC_PILOT_USER_IDS: 'user-a',
      }),
    ).toBe(false);
    expect(
      isUserInSyncAudience(USER_A, {
        EXCLOAD_SYNC_AUDIENCE: 'pilot',
        EXCLOAD_SYNC_PILOT_EMAILS: 'A@localhost.invalid',
      }),
    ).toBe(true);
  });

  it('마스터 스위치가 꺼지면 허용 계정도 막는다', () => {
    process.env.EXCLOAD_SYNC_AUDIENCE = 'pilot';
    process.env.EXCLOAD_SYNC_PILOT_USER_IDS = 'user-a';
    process.env.WORKSPACE_SETTINGS_SYNC_ENABLED = 'false';
    process.env.ORDER_WORKSPACE_SYNC_ENABLED = 'true';
    process.env.ORDER_EXPORT_ENABLED = 'true';
    const cap = syncCapabilityForUser(USER_A);
    expect(cap.workspaceSettings).toBe(false);
    expect(cap.orderWorkspace).toBe(true);
    expect(cap.orderExport).toBe(true);
  });

  it('주문 동기화가 꺼지면 공통 다운로드도 막는다', () => {
    process.env.EXCLOAD_SYNC_AUDIENCE = 'all';
    process.env.ORDER_WORKSPACE_SYNC_ENABLED = 'false';
    process.env.ORDER_EXPORT_ENABLED = 'true';
    expect(syncCapabilityForUser(USER_A).orderExport).toBe(false);
  });

  it('all이면 스위치가 켜진 기능만 연다', () => {
    process.env.EXCLOAD_SYNC_AUDIENCE = 'all';
    process.env.WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    process.env.ORDER_WORKSPACE_SYNC_ENABLED = 'true';
    process.env.ORDER_EXPORT_ENABLED = 'true';
    expect(syncCapabilityForUser(USER_B)).toEqual({
      audience: 'all',
      workspaceSettings: true,
      orderWorkspace: true,
      orderExport: true,
    });
  });
});
