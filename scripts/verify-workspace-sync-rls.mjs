#!/usr/bin/env node
/**
 * 격리 테스트 DB에서 RLS와 테이블 권한을 구분해서 확인한다.
 * 결과는 상태 코드만 출력한다.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { parseEnvFileContent } from './lib/excload-db-env-shared.mjs';
import {
  evaluateWorkspaceSyncConnection,
  WORKSPACE_SYNC_PRIMARY_DB,
  WORKSPACE_SYNC_TEST_ENV_FILE,
  WORKSPACE_SYNC_TEST_PORT,
} from './lib/workspace-sync-test-db-guard.mjs';

const PSQL = 'C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe';

function fail(message) {
  console.error(message);
  process.exit(1);
}

function psql(databaseUrl, sql) {
  const url = new URL(databaseUrl);
  if (url.hostname !== '127.0.0.1' || Number(url.port) !== WORKSPACE_SYNC_TEST_PORT) {
    fail('refusing rls probe outside the isolated test target');
  }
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
      sql,
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        SYSTEMROOT: process.env.SYSTEMROOT,
        WINDIR: process.env.WINDIR,
        COMSPEC: process.env.COMSPEC,
        PATHEXT: process.env.PATHEXT,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        PGPASSWORD: decodeURIComponent(url.password),
        PGOPTIONS: '-c statement_timeout=10000',
      },
    },
  );
  const lines = String(result.stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return {
    ok: result.status === 0,
    stdout: lines[lines.length - 1] ?? '',
    stderr: String(result.stderr ?? '').replace(/postgres(?:ql)?:\/\/\S+/gi, '[url]').trim(),
  };
}

function classify(result) {
  if (result.ok) return 'allowed';
  if (/row-level security/i.test(result.stderr)) return 'blocked-by-rls';
  if (/permission denied/i.test(result.stderr)) return 'blocked-by-privilege';
  return 'error';
}

function main() {
  const env = parseEnvFileContent(fs.readFileSync(path.resolve(process.cwd(), WORKSPACE_SYNC_TEST_ENV_FILE), 'utf8'));
  const connection = evaluateWorkspaceSyncConnection(env, WORKSPACE_SYNC_PRIMARY_DB);
  if (!connection.ok) fail('primary connection failed the safety check');
  const databaseUrl = env.DATABASE_URL;
  const userId = psql(databaseUrl, `SELECT id FROM "User" WHERE email = 'ws-baseline-sync@localhost.invalid'`).stdout;
  if (!/^[a-z0-9]+$/i.test(userId)) fail('baseline user is missing');

  const ownerInsert = psql(
    databaseUrl,
    `INSERT INTO "UserWorkspaceSetting" (id, "userId", key, revision, "updatedAt") VALUES ('rls-probe-row', '${userId}', 'rls-probe', 0, NOW()) ON CONFLICT (id) DO NOTHING`,
  );
  console.log(`owner.insert ${ownerInsert.ok ? 'pass' : 'fail'}`);

  const cases = [
    ['owner.select', `SELECT COUNT(*) FROM "UserWorkspaceSetting" WHERE id = 'rls-probe-row'`],
    ['owner.update', `UPDATE "UserWorkspaceSetting" SET revision = 0 WHERE id = 'rls-probe-row'`],
    [
      'anon.select',
      `DO $$ DECLARE n bigint; BEGIN EXECUTE 'SET LOCAL ROLE excload_ws_anon'; SELECT count(*) INTO n FROM "UserWorkspaceSetting"; RAISE NOTICE 'result:%', n; END $$;`,
    ],
    [
      'authenticated.select',
      `DO $$ DECLARE n bigint; BEGIN EXECUTE 'SET LOCAL ROLE excload_ws_authenticated'; SELECT count(*) INTO n FROM "UserWorkspaceSetting"; RAISE NOTICE 'result:%', n; END $$;`,
    ],
    [
      'anon.insert',
      `BEGIN; SET LOCAL ROLE excload_ws_anon; INSERT INTO "UserWorkspaceSetting" (id, "userId", key, "updatedAt") VALUES ('rls-anon-insert', '${userId}', 'rls-anon', NOW()); ROLLBACK`,
    ],
    [
      'authenticated.insert',
      `BEGIN; SET LOCAL ROLE excload_ws_authenticated; INSERT INTO "UserWorkspaceSetting" (id, "userId", key, "updatedAt") VALUES ('rls-auth-insert', '${userId}', 'rls-auth', NOW()); ROLLBACK`,
    ],
    [
      'anon.update',
      `BEGIN; SET LOCAL ROLE excload_ws_anon; UPDATE "UserWorkspaceSetting" SET revision = 9 WHERE id = 'rls-probe-row'; COMMIT`,
    ],
    [
      'anon.delete',
      `BEGIN; SET LOCAL ROLE excload_ws_anon; DELETE FROM "UserWorkspaceSetting" WHERE id = 'rls-probe-row'; COMMIT`,
    ],
    [
      'authenticated.update',
      `BEGIN; SET LOCAL ROLE excload_ws_authenticated; UPDATE "UserWorkspaceSetting" SET revision = 9 WHERE id = 'rls-probe-row'; COMMIT`,
    ],
    [
      'authenticated.delete',
      `BEGIN; SET LOCAL ROLE excload_ws_authenticated; DELETE FROM "UserWorkspaceSetting" WHERE id = 'rls-probe-row'; COMMIT`,
    ],
    [
      'nopriv.select',
      `BEGIN; SET LOCAL ROLE excload_ws_nopriv; SELECT COUNT(*) FROM "UserWorkspaceSetting"; COMMIT`,
    ],
    [
      'nopriv.insert',
      `BEGIN; SET LOCAL ROLE excload_ws_nopriv; INSERT INTO "UserWorkspaceSetting" (id, "userId", key, "updatedAt") VALUES ('rls-nopriv', '${userId}', 'rls-nopriv', NOW()); ROLLBACK`,
    ],
    [
      'bypass.select',
      `DO $$ DECLARE n bigint; BEGIN EXECUTE 'SET LOCAL ROLE excload_ws_bypass'; SELECT count(*) INTO n FROM "UserWorkspaceSetting" WHERE id = 'rls-probe-row'; RAISE NOTICE 'result:%', n; END $$;`,
    ],
    [
      'app.select',
      `DO $$ DECLARE n bigint; BEGIN EXECUTE 'SET LOCAL ROLE excload_ws_app'; SELECT count(*) INTO n FROM "UserWorkspaceSetting" WHERE id = 'rls-probe-row'; RAISE NOTICE 'result:%', n; END $$;`,
    ],
    [
      'app.insert',
      `BEGIN; SET LOCAL ROLE excload_ws_app; INSERT INTO "UserWorkspaceSetting" (id, "userId", key, revision, "updatedAt") VALUES ('rls-app-insert', '${userId}', 'rls-app', 0, NOW()); ROLLBACK`,
    ],
  ];

  let failed = ownerInsert.ok ? 0 : 1;
  for (const [name, sql] of cases) {
    const result = psql(databaseUrl, sql);
    const outcome = classify(result);
    let status = 'fail';
    if (name === 'owner.select') {
      status = result.ok && result.stdout === '1' ? 'pass' : 'fail';
    } else if (name === 'anon.select' || name === 'authenticated.select' || name === 'bypass.select' || name === 'app.select') {
      const count = /result:(\d+)/.exec(result.stderr)?.[1];
      status = result.ok && count === (name.startsWith('anon') || name.startsWith('authenticated') ? '0' : '1') ? 'pass' : 'fail';
    } else if (name === 'anon.insert' || name === 'authenticated.insert') {
      status = outcome === 'blocked-by-rls' ? 'pass' : 'fail';
    } else if (name === 'owner.update') {
      status = result.ok ? 'pass' : 'fail';
    } else if (name.endsWith('.update') || name.endsWith('.delete')) {
      const revision = psql(databaseUrl, `SELECT revision::text FROM "UserWorkspaceSetting" WHERE id = 'rls-probe-row'`);
      status = result.ok && revision.stdout === '0' ? 'pass' : 'fail';
    } else if (name.startsWith('nopriv')) {
      status = outcome === 'blocked-by-privilege' ? 'pass' : 'fail';
    } else if (name === 'app.insert') {
      status = result.ok ? 'pass' : 'fail';
    }
    if (status !== 'pass') failed += 1;
    console.log(`${name} ${status} ${outcome}`);
  }

  const stillThere = psql(databaseUrl, `SELECT COUNT(*) FROM "UserWorkspaceSetting" WHERE id = 'rls-probe-row'`);
  console.log(`probe-row-remains ${stillThere.stdout === '1' ? 'pass' : 'fail'}`);
  if (stillThere.stdout !== '1') failed += 1;

  const orderInserts = {
    UserOrderWorkspace: `INSERT INTO "UserOrderWorkspace" (id, "userId", kind, "updatedAt") VALUES ('rls-order-anon', '${userId}', 'courier', NOW())`,
    UserOrderRequest: `INSERT INTO "UserOrderRequest" (id, "userId", "workspaceId", "requestId", "payloadHash", "resultJson") VALUES ('rls-order-anon', '${userId}', 'missing-workspace', 'rls-request-1', 'hash', '{}')`,
    UserOrderRow: `INSERT INTO "UserOrderRow" (id, "userId", "workspaceId", "batchRequestId", "updatedAt", "expiresAt") VALUES ('rls-order-anon', '${userId}', 'missing-workspace', 'rls-request-1', NOW(), NOW())`,
    UserOrderDisposition: `INSERT INTO "UserOrderDisposition" ("rowId", "userId", "workspaceId", reason) VALUES ('rls-order-anon', '${userId}', 'missing-workspace', 'deleted')`,
    UserOrderExport: `INSERT INTO "UserOrderExport" (id, "userId", "workspaceId", "requestId", "payloadHash", "fileName", "templateLabel", "orderCount", "pointsCharged", "snapshotCiphertext", "snapshotIv", "snapshotAuthTag", "expiresAt") VALUES ('rls-order-anon', '${userId}', 'missing-workspace', 'rls-export-1', 'hash', 'a.xlsx', 'form', 1, 0, 'cipher', 'iv', 'tag', NOW())`,
    UserOrderExportItem: `INSERT INTO "UserOrderExportItem" ("exportId", "rowId", revision) VALUES ('missing-export', 'rls-order-anon', 1)`,
  };
  for (const [table, insertSql] of Object.entries(orderInserts)) {
    const enabled = psql(
      databaseUrl,
      `SELECT c.relrowsecurity::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = '${table}'`,
    );
    const anon = psql(
      databaseUrl,
      `DO $$ DECLARE n bigint; BEGIN EXECUTE 'SET LOCAL ROLE excload_ws_anon'; SELECT count(*) INTO n FROM "${table}"; RAISE NOTICE 'result:%', n; END $$;`,
    );
    const auth = psql(
      databaseUrl,
      `DO $$ DECLARE n bigint; BEGIN EXECUTE 'SET LOCAL ROLE excload_ws_authenticated'; SELECT count(*) INTO n FROM "${table}"; RAISE NOTICE 'result:%', n; END $$;`,
    );
    const anonInsert = psql(
      databaseUrl,
      `BEGIN; SET LOCAL ROLE excload_ws_anon; ${insertSql}; ROLLBACK`,
    );
    const nopriv = psql(
      databaseUrl,
      `BEGIN; SET LOCAL ROLE excload_ws_nopriv; SELECT COUNT(*) FROM "${table}"; COMMIT`,
    );
    const anonCount = /result:(\d+)/.exec(anon.stderr)?.[1];
    const authCount = /result:(\d+)/.exec(auth.stderr)?.[1];
    const pass =
      enabled.stdout === 'true' &&
      anon.ok &&
      auth.ok &&
      anonCount === '0' &&
      authCount === '0' &&
      classify(anonInsert) === 'blocked-by-rls' &&
      classify(nopriv) === 'blocked-by-privilege';
    console.log(`order.${table} ${pass ? 'pass' : 'fail'} select=${anonCount ?? 'none'}/${authCount ?? 'none'} insert=${classify(anonInsert)} nopriv=${classify(nopriv)}`);
    if (!pass) failed += 1;
  }

  const roles = psql(
    databaseUrl,
    "SELECT string_agg(rolname || ':' || rolsuper::text || ':' || rolbypassrls::text, ',' ORDER BY rolname) FROM pg_roles WHERE rolname LIKE 'excload_ws%'",
  );
  console.log('roles');
  console.log(roles.stdout);
  const paymentGrants = psql(
    databaseUrl,
    "SELECT COUNT(*) FROM information_schema.role_table_grants WHERE table_name = 'Payment' AND grantee IN ('excload_ws_anon','excload_ws_authenticated','excload_ws_nopriv','excload_ws_bypass','excload_ws_app')",
  );
  console.log(`payment-table-grants-to-test-roles ${paymentGrants.stdout}`);
  if (failed > 0) fail(`rls checks failed: ${failed}`);
  console.log('rls checks: pass');
}

main();
