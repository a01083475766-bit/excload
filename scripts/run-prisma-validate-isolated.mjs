#!/usr/bin/env node
/**
 * 격리 테스트 env(.env.workspace-sync-test.local)로만 prisma validate.
 * 비밀번호·URL 전문은 출력하지 않는다. 운영 DIRECT_URL 사용 금지.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseEnvFileContent } from './lib/excload-db-env-shared.mjs';
import {
  WORKSPACE_SYNC_TEST_ENV_FILE,
  WORKSPACE_SYNC_TEST_PORT,
} from './lib/workspace-sync-test-db-guard.mjs';

const envAbs = path.resolve(process.cwd(), WORKSPACE_SYNC_TEST_ENV_FILE);
if (!fs.existsSync(envAbs)) {
  console.error('missing isolated env file');
  process.exit(1);
}
const fileEnv = parseEnvFileContent(fs.readFileSync(envAbs, 'utf8'));
const databaseUrl = fileEnv.DATABASE_URL;
const directUrl = fileEnv.DIRECT_URL;
if (!databaseUrl || !directUrl) {
  console.error('DATABASE_URL and DIRECT_URL required in isolated env');
  process.exit(1);
}
let parsed;
try {
  parsed = new URL(databaseUrl);
} catch {
  console.error('invalid DATABASE_URL');
  process.exit(1);
}
if (parsed.hostname !== '127.0.0.1' || Number(parsed.port) !== WORKSPACE_SYNC_TEST_PORT) {
  console.error('refusing non-isolated DATABASE_URL host/port');
  process.exit(1);
}
const env = {
  ...process.env,
  ...fileEnv,
  DATABASE_URL: databaseUrl,
  DIRECT_URL: directUrl,
};
console.log(`prisma-validate target ${parsed.hostname}:${parsed.port}${parsed.pathname}`);
const result = spawnSync('npx', ['prisma', 'validate'], {
  env,
  encoding: 'utf8',
  shell: true,
  cwd: process.cwd(),
});
process.stdout.write(result.stdout ?? '');
process.stderr.write(result.stderr ?? '');
process.exit(result.status ?? 1);
