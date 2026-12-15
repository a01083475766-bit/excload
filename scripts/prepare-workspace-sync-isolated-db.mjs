#!/usr/bin/env node
/**
 * 격리 테스트 DB에 기존 마이그레이션을 먼저 적용하고, 가짜 결제 행을 넣은 뒤
 * 동기화 마이그레이션을 적용한다. 데이터 초기화 명령은 쓰지 않는다.
 */

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { parseEnvFileContent } from './lib/excload-db-env-shared.mjs';
import {
  evaluateWorkspaceSyncConnection,
  WORKSPACE_SYNC_PRIMARY_DB,
  WORKSPACE_SYNC_RETENTION_DB,
  WORKSPACE_SYNC_TEST_ENV_FILE,
  WORKSPACE_SYNC_TEST_PORT,
} from './lib/workspace-sync-test-db-guard.mjs';

const PSQL = 'C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe';
const ROOT = process.cwd();
const MIGRATION_NAME = '20261214180000_user_workspace_setting';
const MIGRATION_DIR = path.join(ROOT, 'prisma', 'migrations', MIGRATION_NAME);
const HOLD_DIR = path.join(ROOT, '.local', 'held-user-workspace-setting-migration');
const EXPECTED_HASH = '14505297384114baa733628ee398484e783af8434e67b02d16f246b99fe6c482';

const TARGETS = [
  {
    database: WORKSPACE_SYNC_PRIMARY_DB,
    email: 'ws-baseline-sync@localhost.invalid',
    orderId: 'ws-baseline-sync-order',
    amount: 111,
  },
  {
    database: WORKSPACE_SYNC_RETENTION_DB,
    email: 'ws-baseline-pay@localhost.invalid',
    orderId: 'ws-baseline-pay-order',
    amount: 222,
  },
];

function fail(message) {
  console.error(message);
  process.exit(1);
}

function migrationHash() {
  const file = path.join(MIGRATION_DIR, 'migration.sql');
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function assertMigrationHash() {
  if (!fs.existsSync(path.join(MIGRATION_DIR, 'migration.sql'))) {
    fail('sync migration file is not in place');
  }
  const hash = migrationHash();
  if (hash !== EXPECTED_HASH) fail('sync migration hash does not match the recorded value');
  console.log('sync migration hash: match');
}

function holdMigration() {
  if (fs.existsSync(HOLD_DIR)) fail('a held migration directory already exists');
  fs.renameSync(MIGRATION_DIR, HOLD_DIR);
}

function restoreMigration() {
  if (!fs.existsSync(HOLD_DIR)) return;
  if (fs.existsSync(MIGRATION_DIR)) fail('sync migration exists in both locations');
  fs.renameSync(HOLD_DIR, MIGRATION_DIR);
}

function cleanEnv(fileEnv, databaseUrl) {
  return {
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
    TOSS_BILLING_KEY_ENCRYPTION_KEY: fileEnv.TOSS_BILLING_KEY_ENCRYPTION_KEY,
  };
}

function urlFor(baseUrl, database) {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function psql(databaseUrl, sql, file) {
  const url = new URL(databaseUrl);
  if (Number(url.port) !== WORKSPACE_SYNC_TEST_PORT || url.hostname !== '127.0.0.1') {
    fail('refusing psql outside the isolated test target');
  }
  const args = [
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
  ];
  if (file) args.push('-f', file);
  else args.push('-c', sql);
  const result = spawnSync(PSQL, args, {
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
      PGOPTIONS: '-c statement_timeout=15000',
    },
  });
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}`.replace(/postgres(?:ql)?:\/\/\S+/gi, '[url]');
    fail(detail.trim() || 'psql failed');
  }
  return String(result.stdout ?? '').trim();
}

function prismaDeploy(env) {
  const result = spawnSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    shell: true,
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.replace(/postgres(?:ql)?:\/\/\S+/gi, '[url]');
  if (result.status !== 0) {
    console.error(output);
    fail('prisma migrate deploy failed');
  }
  return output;
}

function syncApplied(databaseUrl) {
  const exists = psql(databaseUrl, "SELECT to_regclass('public._prisma_migrations') IS NOT NULL");
  if (exists !== 't') return { baseline: false, sync: false };
  const count = psql(
    databaseUrl,
    `SELECT COUNT(*) FROM _prisma_migrations WHERE migration_name = '${MIGRATION_NAME}' AND finished_at IS NOT NULL`,
  );
  return { baseline: true, sync: count !== '0' };
}

async function withPrisma(databaseUrl, fn) {
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } }, log: ['error'] });
  try {
    return await fn(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

async function ensureSentinel(databaseUrl, target) {
  return withPrisma(databaseUrl, async (prisma) => {
    const user = await prisma.user.upsert({
      where: { email: target.email },
      update: {},
      create: { email: target.email, name: '기준보존', plan: 'FREE' },
      select: { id: true },
    });
    const existing = await prisma.payment.findUnique({
      where: { tossOrderId: target.orderId },
      select: { id: true, userId: true, amount: true, email: true },
    });
    if (existing) return existing;
    return prisma.payment.create({
      data: {
        userId: user.id,
        email: target.email,
        plan: 'FREE',
        amount: target.amount,
        paymentProvider: 'TOSS',
        tossOrderId: target.orderId,
        tossPaymentKey: `virtual-${target.orderId}`,
      },
      select: { id: true, userId: true, amount: true, email: true },
    });
  });
}

async function catalog(databaseUrl) {
  return withPrisma(databaseUrl, async (prisma) => {
    const columns = await prisma.$queryRawUnsafe(
      "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Payment' ORDER BY ordinal_position",
    );
    const rls = await prisma.$queryRawUnsafe(
      "SELECT c.relname AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('Payment','RefundRequest','PaymentCancellation','User') ORDER BY c.relname",
    );
    const counts = await prisma.$queryRawUnsafe(
      'SELECT (SELECT COUNT(*) FROM "User")::int AS users, (SELECT COUNT(*) FROM "Payment")::int AS payments',
    );
    return { columns, rls, counts: counts[0] };
  });
}

function stable(value) {
  return JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item));
}

async function ensureRetentionFixtures(databaseUrl) {
  const fixtures = [
    ['pay-month-20261209@localhost.invalid', 'pay-month-20261209-order', 10000, 'PRO'],
    ['pay-year-20261209@localhost.invalid', 'pay-year-20261209-order', 40000, 'YEARLY'],
  ];
  await withPrisma(databaseUrl, async (prisma) => {
    for (const [email, orderId, amount, plan] of fixtures) {
      const user = await prisma.user.upsert({
        where: { email },
        update: {},
        create: { email, name: '보존대조', plan },
        select: { id: true },
      });
      const existing = await prisma.payment.findUnique({ where: { tossOrderId: orderId }, select: { id: true } });
      if (existing) continue;
      await prisma.payment.create({
        data: {
          userId: user.id,
          email,
          plan,
          amount,
          paymentProvider: 'TOSS',
          tossOrderId: orderId,
          tossPaymentKey: `virtual-${orderId}`,
        },
      });
    }
  });
  console.log(`${WORKSPACE_SYNC_RETENTION_DB}: retention fixture payments present`);
}

async function printWorkspaceCatalog(databaseUrl) {
  const indexes = psql(
    databaseUrl,
    `SELECT indexname FROM pg_indexes WHERE tablename = 'UserWorkspaceSetting' ORDER BY 1`,
  );
  const fk = psql(
    databaseUrl,
    `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public."UserWorkspaceSetting"'::regclass AND contype = 'f'`,
  );
  const rls = psql(
    databaseUrl,
    `SELECT relrowsecurity::text || ':' || relforcerowsecurity::text FROM pg_class WHERE relname = 'UserWorkspaceSetting'`,
  );
  const policies = psql(
    databaseUrl,
    `SELECT COUNT(*) FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relname = 'UserWorkspaceSetting'`,
  );
  console.log(`UserWorkspaceSetting indexes: ${indexes.split(/\r?\n/).filter(Boolean).join(', ')}`);
  console.log(`UserWorkspaceSetting fk: ${fk}`);
  console.log(`UserWorkspaceSetting rls:forced = ${rls}`);
  console.log(`UserWorkspaceSetting policies: ${policies}`);
}

async function main() {
  if (fs.existsSync(HOLD_DIR) && !fs.existsSync(MIGRATION_DIR)) {
    fs.renameSync(HOLD_DIR, MIGRATION_DIR);
    console.log('restored sync migration left by an interrupted run');
  }
  const fileEnv = parseEnvFileContent(fs.readFileSync(path.resolve(ROOT, WORKSPACE_SYNC_TEST_ENV_FILE), 'utf8'));
  assertMigrationHash();
  const primaryUrl = fileEnv.DATABASE_URL;
  const connection = evaluateWorkspaceSyncConnection(
    { ...fileEnv, DATABASE_URL: primaryUrl, DIRECT_URL: primaryUrl },
    WORKSPACE_SYNC_PRIMARY_DB,
  );
  if (!connection.ok) fail('primary connection failed the safety check');

  let held = false;
  try {
    const pendingBaseline = TARGETS.filter((target) => !syncApplied(urlFor(primaryUrl, target.database)).baseline);
    if (pendingBaseline.length > 0) {
      holdMigration();
      held = true;
      for (const target of pendingBaseline) {
        const databaseUrl = urlFor(primaryUrl, target.database);
        const env = cleanEnv(fileEnv, databaseUrl);
        if (!evaluateWorkspaceSyncConnection(env, target.database).ok) fail(`refusing baseline deploy for ${target.database}`);
        console.log(`baseline migrate: ${target.database}`);
        prismaDeploy(env);
      }
      restoreMigration();
      held = false;
      assertMigrationHash();
    }

    /** @type {Record<string, string>} */
    const before = {};
    for (const target of TARGETS) {
      const databaseUrl = urlFor(primaryUrl, target.database);
      const state = syncApplied(databaseUrl);
      if (!state.baseline) fail(`${target.database} baseline migrations are missing`);
      if (state.sync) {
        console.log(`${target.database}: sync migration already applied`);
        continue;
      }
      const sentinel = await ensureSentinel(databaseUrl, target);
      const shot = await catalog(databaseUrl);
      before[target.database] = stable({ sentinel, shot });
      console.log(`${target.database}: sentinel amount ${sentinel.amount} before sync migration`);
    }

    for (const target of TARGETS) {
      const databaseUrl = urlFor(primaryUrl, target.database);
      if (syncApplied(databaseUrl).sync) continue;
      const env = cleanEnv(fileEnv, databaseUrl);
      if (!evaluateWorkspaceSyncConnection(env, target.database).ok) fail(`refusing sync deploy for ${target.database}`);
      console.log(`sync migrate: ${target.database}`);
      prismaDeploy(env);
      const sentinel = await ensureSentinel(databaseUrl, target);
      const shot = await catalog(databaseUrl);
      const after = stable({ sentinel, shot });
      if (before[target.database] !== after) {
        console.error(`${target.database}: payment snapshot changed`);
        fail('existing payment snapshot changed when the sync migration was applied');
      }
      console.log(`${target.database}: payment snapshot unchanged`);
      const again = prismaDeploy(env);
      console.log(
        `${target.database}: second deploy ${again.includes('No pending migrations') ? 'idempotent' : 'completed'}`,
      );
    }
  } finally {
    if (held) restoreMigration();
  }

  assertMigrationHash();
  for (const target of TARGETS) {
    const databaseUrl = urlFor(primaryUrl, target.database);
    psql(databaseUrl, '', path.join(ROOT, 'scripts', 'sql', 'workspace-sync-test-roles.sql'));
    await printWorkspaceCatalog(databaseUrl);
    console.log(`${target.database}: test roles granted on UserWorkspaceSetting`);
  }
  await ensureRetentionFixtures(urlFor(primaryUrl, WORKSPACE_SYNC_RETENTION_DB));
  console.log('isolated migration prepare: done');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'prepare failed');
  process.exit(1);
});
