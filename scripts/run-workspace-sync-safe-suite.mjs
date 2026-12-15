#!/usr/bin/env node
/**
 * 단위 검사와 빌드를 운영 환경변수 없이 실행한다.
 * 빌드에만 격리 테스트 DB 주소를 넘긴다. 마이그레이션 승인은 켜지 않는다.
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { parseEnvFileContent } from './lib/excload-db-env-shared.mjs';
import {
  evaluateWorkspaceSyncTestDb,
  WORKSPACE_SYNC_TEST_ENV_FILE,
} from './lib/workspace-sync-test-db-guard.mjs';

const fileEnv = parseEnvFileContent(
  fs.readFileSync(path.resolve(process.cwd(), WORKSPACE_SYNC_TEST_ENV_FILE), 'utf8'),
);
const guard = evaluateWorkspaceSyncTestDb({
  env: fileEnv,
  envFileName: WORKSPACE_SYNC_TEST_ENV_FILE,
  envFileExists: true,
});
if (!guard.ok) {
  console.error(`safety check failed: ${guard.failedNames.join(',')}`);
  process.exit(1);
}

const base = {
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
  PROGRAMFILES: process.env.PROGRAMFILES,
  NODE_ENV: 'test',
};

function run(title, args, extra = {}, command = 'npx') {
  console.log(`\n== ${title} ==`);
  const result = spawnSync(command, args, {
    env: { ...base, ...extra, NODE_ENV: extra.NODE_ENV ?? 'test' },
    stdio: 'inherit',
    shell: true,
  });
  console.log(`== ${title} exit ${result.status ?? 1} ==`);
  return result.status ?? 1;
}

const inherited = [
  'DATABASE_URL',
  'DIRECT_URL',
  'STRIPE_SECRET_KEY',
  'TOSS_SECRET_KEY',
  'OPENAI_API_KEY',
  'SUPABASE_URL',
  'PRISMA_MIGRATE_DEPLOY',
  'CONFIRM_PRODUCTION_MIGRATE',
].filter((key) => String(process.env[key] ?? '').trim().length > 0);
console.log(`inherited-secret-keys: ${inherited.length === 0 ? 'none' : inherited.join(',')}`);

const codes = [];
codes.push(run('prisma validate', ['prisma', 'validate'], {
  DATABASE_URL: fileEnv.DATABASE_URL,
  DIRECT_URL: fileEnv.DIRECT_URL,
}));
codes.push(run('prisma generate', ['prisma', 'generate']));
codes.push(run('typescript', ['tsc', '--noEmit', '--pretty', 'false']));
codes.push(run('eslint', ['eslint']));
codes.push(run('vitest', ['vitest', 'run']));
codes.push(
  run('build', ['run', 'build'], {
    NODE_ENV: 'production',
    DATABASE_URL: fileEnv.DATABASE_URL,
    DIRECT_URL: fileEnv.DIRECT_URL,
    EXCLOAD_WORKSPACE_SETTINGS_KEY: fileEnv.EXCLOAD_WORKSPACE_SETTINGS_KEY,
    TOSS_BILLING_KEY_ENCRYPTION_KEY: fileEnv.TOSS_BILLING_KEY_ENCRYPTION_KEY,
    WORKSPACE_SETTINGS_SYNC_ENABLED: 'false',
    NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED: 'false',
    ORDER_WORKSPACE_SYNC_ENABLED: 'false',
    NEXT_PUBLIC_ORDER_WORKSPACE_SYNC_ENABLED: 'false',
    ORDER_EXPORT_ENABLED: 'false',
    NEXT_PUBLIC_ORDER_EXPORT_ENABLED: 'false',
    NEXTAUTH_URL: 'http://127.0.0.1:3000',
    NEXTAUTH_SECRET: crypto.randomBytes(32).toString('hex'),
  }, 'npm'),
);

const failed = codes.filter((code) => code !== 0).length;
console.log(`safe-suite-failed: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
