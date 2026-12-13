import type { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '@/app/lib/prisma';
import { getMonthlyGrantForPlan } from '@/app/lib/open-beta-policy';

type UsageDb = Prisma.TransactionClient | PrismaClient;

export const PAID_ACCESS_ENDED_FREE_USAGE = 'PAID_ACCESS_ENDED_FREE_USAGE';

const PLAN_RESET_REASONS = new Set([
  'TOSS_PAYMENT_RESET',
  'TOSS_RENEWAL_RESET',
  'YEARLY_MONTHLY_USAGE_RESET',
  'STRIPE_PAYMENT_RESET',
  'STRIPE_CHECKOUT_COMPLETED',
  'STRIPE_REFUND_ADJUST',
  'FREE플랜_월간사용량리셋지급',
  'FREE플랜_월간사용량자동지급',
  'BETA플랜_월간사용량리셋지급',
  'EMAIL_VERIFICATION_BONUS',
]);

type PointRow = { change: number; reason: string; createdAt: Date };

function isPreservedGrant(reason: string): boolean {
  return (
    reason === 'AKMAN' ||
    reason === 'ADMIN_MANUAL_ADJUSTMENT' ||
    reason === '사용량 제공' ||
    reason.startsWith('MANUAL_PAYMENT_PROCESS_') ||
    reason.includes('구매') ||
    reason.includes('PURCHASE')
  );
}

function isPlanReset(reason: string): boolean {
  return PLAN_RESET_REASONS.has(reason) || reason.startsWith('ADMIN_PLAN_CHANGE_');
}

/**
 * 유료 사용량과 관리자·구매 지급을 나눈다.
 * 차감은 유료 사용량에서 먼저 빼고, 관리자·구매 지급은 그 다음에만 줄어든다.
 * 결제 리셋으로 잔액이 맞춰진 시점의 이전 잔여는 유료 사용량으로 본다.
 */
export function preservedPointsAfterUsage(rows: PointRow[]): number {
  const ordered = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  let balance = 0;
  let preserved = 0;
  for (const row of ordered) {
    if (
      row.reason === 'REFUND_REQUEST_HOLD' ||
      row.reason.startsWith('REFUND_REQUEST_RESTORE:') ||
      row.reason === PAID_ACCESS_ENDED_FREE_USAGE
    ) {
      balance += row.change;
      continue;
    }
    if (isPlanReset(row.reason)) {
      balance += row.change;
      preserved = 0;
      continue;
    }
    if (row.reason === 'AKMAN' || row.reason === 'ADMIN_MANUAL_ADJUSTMENT') {
      if (row.change >= 0) preserved += row.change;
      else preserved = Math.max(0, preserved + row.change);
      balance += row.change;
      continue;
    }
    if (isPreservedGrant(row.reason) && row.change > 0) {
      preserved += row.change;
      balance += row.change;
      continue;
    }
    const before = balance;
    balance += row.change;
    if (row.change < 0) {
      const subscriptionBefore = Math.max(0, before - preserved);
      const takenFromPreserved = Math.max(0, -row.change - subscriptionBefore);
      preserved = Math.max(0, preserved - takenFromPreserved);
    }
  }
  return Math.max(0, preserved);
}

export function freeUsageTarget(preserved: number, now = new Date()): number {
  return (getMonthlyGrantForPlan('FREE', now)?.amount ?? 5000) + preserved;
}

/** 유료 권한이 끝난 뒤 무료 회원 사용량으로 맞춘다. 관리자 지급과 구매분은 남긴다. */
export async function applyFreeMemberUsage(
  userId: string,
  now = new Date(),
  db: UsageDb = prisma,
): Promise<number> {
  const [user, rows] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { points: true } }),
    db.pointHistory.findMany({
      where: { userId },
      select: { change: true, reason: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  if (!user) return 0;
  const target = freeUsageTarget(preservedPointsAfterUsage(rows), now);
  if (user.points === target) return target;
  const updated = await db.user.updateMany({
    where: { id: userId, points: user.points },
    data: { points: target },
  });
  if (updated.count === 1 && target !== user.points) {
    await db.pointHistory.create({
      data: {
        userId,
        change: target - user.points,
        reason: PAID_ACCESS_ENDED_FREE_USAGE,
      },
    });
  }
  return target;
}
