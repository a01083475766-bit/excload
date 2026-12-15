#!/usr/bin/env node
/**
 * 운영 클러스터(포트 5432)와 분리된 PostgreSQL 16 테스트 클러스터를 만든다.
 * 기존 데이터 디렉터리와 기존 데이터베이스는 지우지 않는다.
 * 비밀번호와 암호 키는 파일에만 쓰고 출력하지 않는다.
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';

import { parseEnvFileContent } from './lib/excload-db-env-shared.mjs';
import {
  evaluateWorkspaceSyncTestDb,
  WORKSPACE_SYNC_PRIMARY_DB,
  WORKSPACE_SYNC_RETENTION_DB,
  WORKSPACE_SYNC_TEST_ENV_FILE,
  WORKSPACE_SYNC_TEST_PORT,
  WORKSPACE_SYNC_TEST_USER,
} from './lib/workspace-sync-test-db-guard.mjs';

const PG_BIN = 'C:\\Program Files\\PostgreSQL\\16\\bin';
const ROOT = process.cwd();
const LOCAL = path.join(ROOT, '.local');
const DATA_DIR = path.join(LOCAL, 'pg-workspace-sync-test');
const LOG_FILE = path.join(LOCAL, 'pg-workspace-sync-test.log');
const ENV_FILE = path.join(ROOT, WORKSPACE_SYNC_TEST_ENV_FILE);

function fail(message) {
  console.error(message);
  process.exit(1);
}

function run(bin, args, options = {}) {
  const result = spawnSync(bin, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) {
    fail(`${path.basename(bin)} failed (${result.status})`);
  }
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.end();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

function databaseUrl(password, database) {
  const url = new URL(`postgresql://127.0.0.1:${WORKSPACE_SYNC_TEST_PORT}`);
  url.username = WORKSPACE_SYNC_TEST_USER;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

function writeEnv(password, workspaceKey, sealKey) {
  const primary = databaseUrl(password, WORKSPACE_SYNC_PRIMARY_DB);
  const retention = databaseUrl(password, WORKSPACE_SYNC_RETENTION_DB);
  const body = [
    '# Isolated local PostgreSQL cluster for workspace-settings verification.',
    '# Do not point this file at production or at port 5432.',
    'EXCLOAD_ENV_PROFILE=workspace-sync-test',
    `DATABASE_URL=${primary}`,
    `DIRECT_URL=${primary}`,
    `WORKSPACE_SYNC_RETENTION_DATABASE_URL=${retention}`,
    `WORKSPACE_SYNC_RETENTION_DIRECT_URL=${retention}`,
    'WORKSPACE_SETTINGS_SYNC_ENABLED=false',
    'NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED=false',
    `EXCLOAD_WORKSPACE_SETTINGS_KEY=${workspaceKey}`,
    `TOSS_BILLING_KEY_ENCRYPTION_KEY=${sealKey}`,
    '',
  ].join('\n');
  fs.writeFileSync(ENV_FILE, body, { encoding: 'utf8' });
}

function readPassword() {
  const env = parseEnvFileContent(fs.readFileSync(ENV_FILE, 'utf8'));
  const parsed = new URL(env.DATABASE_URL);
  return decodeURIComponent(parsed.password);
}

async function main() {
  if (WORKSPACE_SYNC_TEST_PORT === 5432) fail('refusing to use the existing cluster port');
  fs.mkdirSync(LOCAL, { recursive: true });
  const versionFile = path.join(DATA_DIR, 'PG_VERSION');
  const clusterExists = fs.existsSync(versionFile);

  if (fs.existsSync(DATA_DIR) && !clusterExists) {
    fail('data directory exists but is not a PostgreSQL cluster; it was left untouched');
  }
  if (clusterExists && !fs.existsSync(ENV_FILE)) {
    fail('cluster exists but the test env file is missing; password was not reset');
  }
  if (!clusterExists && fs.existsSync(ENV_FILE)) {
    fail('test env file exists without a cluster; it was not overwritten');
  }

  if (!clusterExists) {
    const password = crypto.randomBytes(24).toString('base64url');
    const workspaceKey = crypto.randomBytes(32).toString('base64');
    const sealKey = crypto.randomBytes(32).toString('base64');
    const passwordFile = path.join(LOCAL, 'pg-admin.pw');
    fs.writeFileSync(passwordFile, password, { encoding: 'utf8' });
    run(path.join(PG_BIN, 'initdb.exe'), [
      '-D',
      DATA_DIR,
      '-U',
      WORKSPACE_SYNC_TEST_USER,
      '--pwfile',
      passwordFile,
      '--auth=scram-sha-256',
      '--encoding=UTF8',
      '--locale=C',
    ]);
    fs.appendFileSync(
      path.join(DATA_DIR, 'postgresql.conf'),
      `\nlisten_addresses = '127.0.0.1'\nport = ${WORKSPACE_SYNC_TEST_PORT}\nlog_statement = 'none'\n`,
    );
    fs.writeFileSync(
      path.join(DATA_DIR, 'pg_hba.conf'),
      [
        '# Isolated workspace sync test cluster. Loopback only.',
        'local all all reject',
        'host all all 127.0.0.1/32 scram-sha-256',
        'host all all ::1/128 reject',
        'host all all 0.0.0.0/0 reject',
        'host all all ::/0 reject',
        '',
      ].join('\n'),
    );
    fs.writeFileSync(path.join(DATA_DIR, 'EXCLOAD_ISOLATED_CLUSTER.txt'), 'port 54329 loopback test cluster\n');
    writeEnv(password, workspaceKey, sealKey);
    fs.unlinkSync(passwordFile);
  }

  const status = spawnSync(path.join(PG_BIN, 'pg_ctl.exe'), ['-D', DATA_DIR, 'status'], { encoding: 'utf8' });
  if (status.status !== 0) {
    if (await portOpen(WORKSPACE_SYNC_TEST_PORT)) {
      fail(`port ${WORKSPACE_SYNC_TEST_PORT} is already in use by another process`);
    }
    run(path.join(PG_BIN, 'pg_ctl.exe'), ['-D', DATA_DIR, '-l', LOG_FILE, 'start']);
  }

  const password = readPassword();
  const env = {
    PATH: process.env.PATH,
    SYSTEMROOT: process.env.SYSTEMROOT,
    WINDIR: process.env.WINDIR,
    COMSPEC: process.env.COMSPEC,
    PATHEXT: process.env.PATHEXT,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    PGPASSWORD: password,
    PGOPTIONS: '-c statement_timeout=10000',
  };
  const psql = path.join(PG_BIN, 'psql.exe');
  for (const database of [WORKSPACE_SYNC_PRIMARY_DB, WORKSPACE_SYNC_RETENTION_DB]) {
    const probe = spawnSync(
      psql,
      ['-h', '127.0.0.1', '-p', String(WORKSPACE_SYNC_TEST_PORT), '-U', WORKSPACE_SYNC_TEST_USER, '-d', 'postgres', '-tA', '-c', `SELECT 1 FROM pg_database WHERE datname = '${database}'`],
      { encoding: 'utf8', env },
    );
    if (probe.status !== 0) fail(`could not inspect database name ${database}`);
    if (probe.stdout.trim() === '1') {
      console.log(`database kept: ${database}`);
      continue;
    }
    run(
      psql,
      ['-h', '127.0.0.1', '-p', String(WORKSPACE_SYNC_TEST_PORT), '-U', WORKSPACE_SYNC_TEST_USER, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', `CREATE DATABASE "${database}"`],
      { env },
    );
    console.log(`database created: ${database}`);
  }

  const written = parseEnvFileContent(fs.readFileSync(ENV_FILE, 'utf8'));
  const guard = evaluateWorkspaceSyncTestDb({
    env: written,
    envFileName: WORKSPACE_SYNC_TEST_ENV_FILE,
    envFileExists: true,
  });
  if (!guard.ok) fail(`env file failed its own safety check: ${guard.failedNames.join(',')}`);
  console.log(`isolated cluster ready on 127.0.0.1:${WORKSPACE_SYNC_TEST_PORT}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'bootstrap failed');
  process.exit(1);
});
