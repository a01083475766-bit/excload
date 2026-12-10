/**
 * build:vercel 에서만 사용한다.
 * PRISMA_MIGRATE_DEPLOY=yes 가 없으면 migrate deploy 를 실행하지 않는다.
 * 운영 DB 주소면 CONFIRM_PRODUCTION_MIGRATE=yes 가 추가로 있어야 한다.
 * 접속 주소는 출력하지 않는다.
 */
import { spawnSync } from 'node:child_process';
import { EXCLOAD_PROD_SUPABASE_REF } from './lib/excload-db-env-shared.mjs';

const databaseUrl = process.env.DATABASE_URL || '';
const directUrl = process.env.DIRECT_URL || '';
const target = `${databaseUrl}\n${directUrl}`;

if (process.env.PRISMA_MIGRATE_DEPLOY !== 'yes') {
  console.log('prisma migrate deploy skipped');
  process.exit(0);
}

if (target.includes(EXCLOAD_PROD_SUPABASE_REF) && process.env.CONFIRM_PRODUCTION_MIGRATE !== 'yes') {
  console.error('production database migrate refused');
  process.exit(1);
}

const result = spawnSync('npx', ['prisma', 'migrate', 'deploy'], {
  stdio: 'inherit',
  shell: true,
});
process.exit(result.status ?? 1);
