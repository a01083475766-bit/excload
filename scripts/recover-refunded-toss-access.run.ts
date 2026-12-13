// @ts-nocheck
const PRODUCTION_REF = 'xtlgtphceakmzmtqihnn';

function databaseUrl() {
  return process.env.DIRECT_URL?.trim() || process.env.DATABASE_URL?.trim() || '';
}

async function main() {
  const paymentId = process.env.RECOVERY_PAYMENT_ID?.trim() || '';
  const execute = process.env.RECOVERY_EXECUTE === 'yes';
  const url = databaseUrl();
  if (!paymentId) {
    console.error('RECOVERY_PAYMENT_ID가 필요합니다.');
    process.exit(1);
  }
  if (!url) {
    console.error('DIRECT_URL 또는 DATABASE_URL이 필요합니다.');
    process.exit(1);
  }
  if (url.includes(PRODUCTION_REF) && process.env.CONFIRM_PRODUCTION_RECOVERY !== 'yes') {
    console.error('운영 데이터베이스입니다. CONFIRM_PRODUCTION_RECOVERY=yes 없이 실행하지 않습니다.');
    process.exit(1);
  }
  if (!process.env.DATABASE_URL?.trim()) process.env.DATABASE_URL = url;

  const { prisma } = await import('../app/lib/prisma.ts');
  const { recoverRefundedTossAccess } = await import('../app/lib/toss/recover-refunded-access.ts');
  try {
    const outcome = await recoverRefundedTossAccess({ paymentId, execute });
    console.log(JSON.stringify({ execute, outcome }));
    if (!outcome.ok) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'recovery failed';
  console.error(message.includes('://') ? '데이터베이스에 연결하지 못했습니다.' : message);
  process.exit(1);
});
