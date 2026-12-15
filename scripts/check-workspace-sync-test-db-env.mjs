#!/usr/bin/env node
/**
 * 등록정보 동기화 격리 테스트 DB preflight.
 * `.env.workspace-sync-test.local` 만 읽고, 통과한 뒤에만 그 접속으로 SELECT 한다.
 * 비밀번호, 암호 키, 접속 문자열은 출력하지 않는다.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { parseEnvFileContent } from './lib/excload-db-env-shared.mjs';
import {
  evaluateWorkspaceSyncTestDb,
  formatWorkspaceSyncPreflight,
  WORKSPACE_SYNC_TEST_ENV_FILE,
  WORKSPACE_SYNC_TEST_PORT,
} from './lib/workspace-sync-test-db-guard.mjs';

const PSQL = 'C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe';

function identitySql() {
  return "SELECT current_database() || '|' || COALESCE(inet_server_addr()::text, '') || '|' || inet_server_port()::text;";
}

/**
 * @param {string} databaseUrl
 * @param {NodeJS.ProcessEnv} baseEnv
 */
function queryIdentity(databaseUrl, baseEnv) {
  const url = new URL(databaseUrl);
  const result = spawnSync(
    PSQL,
    [
      '-h',
      url.hostname,
      '-p',
      url.port,
      '-U',
      decodeURIComponent(url.username),
      '-d',
      decodeURIComponent(url.pathname.replace(/^\//, '')),
      '-v',
      'ON_ERROR_STOP=1',
      '-tA',
      '-c',
      identitySql(),
    ],
    {
      encoding: 'utf8',
      env: {
        ...baseEnv,
        PGPASSWORD: decodeURIComponent(url.password),
        PGOPTIONS: '-c statement_timeout=5000',
      },
    },
  );
  if (result.status !== 0) {
    return { ok: false, detail: 'connection-failed' };
  }
  const [database, address, port] = String(result.stdout ?? '')
    .trim()
    .split('|');
  const expectedDatabase = decodeURIComponent(url.pathname.replace(/^\//, ''));
  const addressOk = address === '127.0.0.1' || address === '127.0.0.1/32' || address === '::1';
  const ok =
    database === expectedDatabase &&
    addressOk &&
    Number(port) === WORKSPACE_SYNC_TEST_PORT &&
    Number(url.port) === WORKSPACE_SYNC_TEST_PORT;
  return {
    ok,
    detail: ok ? `${database}@${address}:${port}` : 'identity-mismatch',
  };
}

function main() {
  const envAbs = path.resolve(process.cwd(), WORKSPACE_SYNC_TEST_ENV_FILE);
  const envFileExists = fs.existsSync(envAbs);
  const env = envFileExists ? parseEnvFileContent(fs.readFileSync(envAbs, 'utf8')) : {};
  const result = evaluateWorkspaceSyncTestDb({
    env,
    envFileName: WORKSPACE_SYNC_TEST_ENV_FILE,
    envFileExists,
  });
  const lines = [formatWorkspaceSyncPreflight(result)];

  if (!result.ok) {
    console.log(lines.join('\n'));
    process.exit(1);
  }

  const baseEnv = {
    PATH: process.env.PATH,
    SYSTEMROOT: process.env.SYSTEMROOT,
    WINDIR: process.env.WINDIR,
    COMSPEC: process.env.COMSPEC,
    PATHEXT: process.env.PATHEXT,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
  };
  const primary = queryIdentity(env.DATABASE_URL, baseEnv);
  lines.push(`- connected-primary: ${primary.ok ? 'pass' : 'fail'} (${primary.detail})`);
  const retention = queryIdentity(env.WORKSPACE_SYNC_RETENTION_DATABASE_URL, baseEnv);
  lines.push(`- connected-retention: ${retention.ok ? 'pass' : 'fail'} (${retention.detail})`);
  console.log(lines.join('\n'));
  process.exit(primary.ok && retention.ok ? 0 : 1);
}

main();
