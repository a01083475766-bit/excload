import { describe, expect, it } from 'vitest';

import {
  evaluateWorkspaceSyncConnection,
  evaluateWorkspaceSyncTestDb,
  formatWorkspaceSyncPreflight,
  reportContainsSecrets,
  WORKSPACE_SYNC_PRIMARY_DB,
  WORKSPACE_SYNC_RETENTION_DB,
  WORKSPACE_SYNC_TEST_PORT,
  WORKSPACE_SYNC_TEST_USER,
} from '../lib/workspace-sync-test-db-guard.mjs';

const PASSWORD = 'test-password-not-real';
const KEY = Buffer.alloc(32, 7).toString('base64');
const SEAL = Buffer.alloc(32, 8).toString('base64');

function url(database: string) {
  return `postgresql://${WORKSPACE_SYNC_TEST_USER}:${PASSWORD}@127.0.0.1:${WORKSPACE_SYNC_TEST_PORT}/${database}`;
}

function baseEnv(overrides: Record<string, string | undefined> = {}) {
  const merged: Record<string, string | undefined> = {
    DATABASE_URL: url(WORKSPACE_SYNC_PRIMARY_DB),
    DIRECT_URL: url(WORKSPACE_SYNC_PRIMARY_DB),
    WORKSPACE_SYNC_RETENTION_DATABASE_URL: url(WORKSPACE_SYNC_RETENTION_DB),
    WORKSPACE_SYNC_RETENTION_DIRECT_URL: url(WORKSPACE_SYNC_RETENTION_DB),
    EXCLOAD_WORKSPACE_SETTINGS_KEY: KEY,
    TOSS_BILLING_KEY_ENCRYPTION_KEY: SEAL,
    WORKSPACE_SETTINGS_SYNC_ENABLED: 'false',
    NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED: 'false',
    ...overrides,
  };
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(merged)) {
    if (value !== undefined) out[name] = value;
  }
  return out;
}

function run(env: Record<string, string>, fileName = '.env.workspace-sync-test.local') {
  return evaluateWorkspaceSyncTestDb({
    env,
    envFileName: fileName,
    envFileExists: true,
  });
}

describe('evaluateWorkspaceSyncTestDb', () => {
  it('격리된 로컬 테스트 DB 쌍을 통과시킨다', () => {
    const result = run(baseEnv());
    expect(result.ok).toBe(true);
    const text = formatWorkspaceSyncPreflight(result);
    expect(reportContainsSecrets(text, [PASSWORD, KEY, SEAL, url(WORKSPACE_SYNC_PRIMARY_DB)])).toEqual([]);
    expect(text).toContain('127.0.0.1:54329/excload_workspace_sync_test');
  });

  it('기존 클러스터 포트와 운영 주소를 거절한다', () => {
    const port = run(
      baseEnv({
        DATABASE_URL: url(WORKSPACE_SYNC_PRIMARY_DB).replace(':54329', ':5432'),
        DIRECT_URL: url(WORKSPACE_SYNC_PRIMARY_DB).replace(':54329', ':5432'),
      }),
    );
    expect(port.ok).toBe(false);
    expect(port.failedNames).toContain('primary-database');

    const remote = run(
      baseEnv({
        DATABASE_URL: 'postgresql://excload_ws_admin:secret@db.xtlgtphceakmzmtqihnn.supabase.co:5432/postgres',
        DIRECT_URL: 'postgresql://excload_ws_admin:secret@db.xtlgtphceakmzmtqihnn.supabase.co:5432/postgres',
      }),
    );
    expect(remote.ok).toBe(false);
    expect(remote.failedNames).toContain('remote-database-marker');
  });

  it('결제 API 키, 마이그레이션 승인, 동기화 스위치가 있으면 거절한다', () => {
    const result = run(
      baseEnv({
        STRIPE_SECRET_KEY: 'sk_live_example',
        TOSS_SECRET_KEY: 'live',
        PRISMA_MIGRATE_DEPLOY: 'yes',
        WORKSPACE_SETTINGS_SYNC_ENABLED: 'true',
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.failedNames).toEqual(
      expect.arrayContaining(['external-service-env', 'migrate-approval', 'sync-switch']),
    );
  });

  it('DATABASE_URL 과 DIRECT_URL 이 다르면 거절한다', () => {
    const result = run(
      baseEnv({
        DIRECT_URL: url(WORKSPACE_SYNC_RETENTION_DB),
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.failedNames).toContain('primary-database');
  });

  it('접속 재검사는 테스트 프로세스의 동기화 스위치를 이유로 막지 않는다', () => {
    const env = baseEnv({ WORKSPACE_SETTINGS_SYNC_ENABLED: 'true' });
    expect(evaluateWorkspaceSyncConnection(env, WORKSPACE_SYNC_PRIMARY_DB).ok).toBe(true);
    expect(run(env).ok).toBe(false);
  });
});
