/**
 * 토스 전액 환불 뒤 유료 권한이 남은 회원을 한 번 맞춘다.
 * 결제·취소·환불 원장, 카드, 과거 Stripe 행은 삭제하거나 수정하지 않는다.
 *
 * 기본은 점검만 한다. 반영하려면 아래를 모두 지정한다.
 *   RECOVERY_EXECUTE=yes
 *   RECOVERY_PAYMENT_ID=<전액 환불된 토스 Payment id>
 * 운영 데이터베이스는 CONFIRM_PRODUCTION_RECOVERY=yes 가 없으면 거부한다.
 *
 *   node scripts/recover-refunded-toss-access.mjs
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const child = spawnSync(
  process.execPath,
  [
    '--experimental-strip-types',
    '--import',
    pathToFileURL(fileURLToPath(new URL('./app-ts-loader.register.mjs', import.meta.url))).href,
    fileURLToPath(new URL('./recover-refunded-toss-access.run.ts', import.meta.url)),
  ],
  { stdio: 'inherit', env: process.env },
);
process.exit(child.status ?? 1);
