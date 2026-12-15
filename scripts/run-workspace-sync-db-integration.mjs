#!/usr/bin/env node
/**
 * 격리 테스트 환경파일만 넘겨 동기화 DB 통합 테스트를 실행한다.
 * 운영 환경변수와 포트 5432 는 전달하지 않는다.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { parseEnvFileContent } from './lib/excload-db-env-shared.mjs';
import {
  evaluateWorkspaceSyncConnection,
  evaluateWorkspaceSyncTestDb,
  WORKSPACE_SYNC_PRIMARY_DB,
  WORKSPACE_SYNC_TEST_ENV_FILE,
} from './lib/workspace-sync-test-db-guard.mjs';

const fileEnv = parseEnvFileContent(
  fs.readFileSync(path.resolve(process.cwd(), WORKSPACE_SYNC_TEST_ENV_FILE), 'utf8'),
);
const fileCheck = evaluateWorkspaceSyncTestDb({
  env: fileEnv,
  envFileName: WORKSPACE_SYNC_TEST_ENV_FILE,
  envFileExists: true,
});
if (!fileCheck.ok) {
  console.error(`safety check failed: ${fileCheck.failedNames.join(',')}`);
  process.exit(1);
}

const mode = process.argv[2] ?? 'workspace';
const databaseUrl = mode === 'retention' ? fileEnv.WORKSPACE_SYNC_RETENTION_DATABASE_URL : fileEnv.DATABASE_URL;
const expectedDatabase = mode === 'retention' ? 'excload_payment_test' : WORKSPACE_SYNC_PRIMARY_DB;
const env = {
  PATH: process.env.PATH,
  SYSTEMROOT: process.env.SYSTEMROOT,
  WINDIR: process.env.WINDIR,
  COMSPEC: process.env.COMSPEC,
  PATHEXT: process.env.PATHEXT,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  USERPROFILE: process.env.USERPROFILE,
  APPDATA: process.env.APPDATA,
  LOCALAPPDATA: process.env.LOCALAPPDATA,
  HOMEDRIVE: process.env.HOMEDRIVE,
  HOMEPATH: process.env.HOMEPATH,
  NODE_ENV: 'test',
  DATABASE_URL: databaseUrl,
  DIRECT_URL: databaseUrl,
  EXCLOAD_WORKSPACE_SETTINGS_KEY: fileEnv.EXCLOAD_WORKSPACE_SETTINGS_KEY,
  EXCLOAD_ORDER_WORKSPACE_KEY:
    fileEnv.EXCLOAD_ORDER_WORKSPACE_KEY || Buffer.alloc(32, 9).toString('base64'),
  TOSS_BILLING_KEY_ENCRYPTION_KEY: fileEnv.TOSS_BILLING_KEY_ENCRYPTION_KEY,
  WORKSPACE_SETTINGS_SYNC_ENABLED: 'false',
  NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED: 'false',
};
if (!evaluateWorkspaceSyncConnection(env, expectedDatabase).ok) {
  console.error('connection safety check failed');
  process.exit(1);
}

const args =
  mode === 'retention'
    ? ['vitest', 'run', 'app/lib/delete-user-account.retention.test.ts']
    : ['vitest', 'run', '--config', 'vitest.workspace-sync-db.config.ts'];

const result = spawnSync('npx', args, { stdio: 'inherit', env, shell: true });
process.exit(result.status ?? 1);
