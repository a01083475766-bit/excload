/** 테스트에서만 바꾸는 보관·용량 설정. 운영 정책으로 확정하지 않는다. */

export type OrderWorkspaceLimits = {
  retentionDays: number;
  maxRows: number;
  maxBytes: number;
};

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return parsed;
}

export function orderWorkspaceLimits(
  env: Record<string, string | undefined> = process.env,
): OrderWorkspaceLimits {
  return {
    retentionDays: positiveInt(env.ORDER_WORKSPACE_RETENTION_DAYS, 7),
    maxRows: positiveInt(env.ORDER_WORKSPACE_MAX_ROWS, 2500),
    maxBytes: positiveInt(env.ORDER_WORKSPACE_MAX_BYTES, 8_000_000),
  };
}

export function orderExportRetentionDays(
  env: Record<string, string | undefined> = process.env,
): number {
  return positiveInt(env.ORDER_EXPORT_RETENTION_DAYS, 20);
}

/** 한 번의 만료 정리에서 다루는 최대 행·히스토리·요청 수. */
export function orderWorkspacePurgeBatchSize(
  env: Record<string, string | undefined> = process.env,
): number {
  return positiveInt(env.ORDER_WORKSPACE_PURGE_BATCH, 200);
}

/**
 * cron/함수 실행 시간 예산(ms). 미설정이면 제한 없이 배치를 이어 간다.
 * Vercel 요금제별 cron/함수 제한보다 짧게 두는 것을 권장한다.
 */
export function orderWorkspacePurgeDeadlineMs(
  env: Record<string, string | undefined> = process.env,
  startedAt = Date.now(),
): number | undefined {
  const budget = positiveInt(env.ORDER_WORKSPACE_PURGE_DEADLINE_MS, 0);
  if (budget < 1) return undefined;
  return startedAt + budget;
}

export function addDays(from: Date, days: number): Date {
  return new Date(from.getTime() + days * 24 * 60 * 60 * 1000);
}
