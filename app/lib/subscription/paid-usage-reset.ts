/**
 * 연간 회원 월간 사용량 리셋.
 * 결제 승인과 분리되어 있으며 토스 API를 호출하지 않는다.
 */
import { prisma } from '@/app/lib/prisma';
import { PAID_MONTHLY_POINTS } from '@/app/lib/subscription/plan-change';

export const YEARLY_MONTHLY_USAGE_RESET_REASON = 'YEARLY_MONTHLY_USAGE_RESET';

export type YearlyUsageResetUser = {
  id: string;
  email: string;
  plan: string;
  points: number;
  nextPointDate: Date | null;
  nextBillingDate: Date | null;
  subscriptionStatus: string | null;
  cancelAtPeriodEnd: boolean;
};

export type YearlyUsageResetResult =
  | {
      status: 'granted';
      grantedAmount: number;
      user: {
        id: string;
        email: string;
        plan: string;
        points: number;
        nextPointDate: Date | null;
      };
    }
  | {
      status: 'already_granted' | 'not_due' | 'not_eligible';
      user: {
        id: string;
        email: string;
        plan: string;
        points: number;
        nextPointDate: Date | null;
      };
      reason?: string;
    };

/** 원래 일자를 유지한 채 months개월 뒤를 계산한다. 31일·윤년 2월은 그달의 말일로 맞춘다. */
export function addMonthsKeepingOriginalDay(base: Date, months: number): Date {
  const year = base.getFullYear();
  const month = base.getMonth();
  const day = base.getDate();
  const hour = base.getHours();
  const minute = base.getMinutes();
  const second = base.getSeconds();
  const millisecond = base.getMilliseconds();
  const target = new Date(year, month + months, 1, hour, minute, second, millisecond);
  const lastDay = new Date(year, month + months + 1, 0).getDate();
  target.setDate(Math.min(day, lastDay));
  return target;
}

/**
 * 놓친 달은 건너뛴다. 지급은 한 번이고, 다음 예정일은 anchor의 일자를 유지한 미래 시각이다.
 */
export function nextFutureMonthlyDate(anchor: Date, now: Date): Date {
  let months = 1;
  let next = addMonthsKeepingOriginalDay(anchor, months);
  while (next.getTime() <= now.getTime() && months < 120) {
    months += 1;
    next = addMonthsKeepingOriginalDay(anchor, months);
  }
  return next;
}

function snapshot(user: YearlyUsageResetUser) {
  return {
    id: user.id,
    email: user.email,
    plan: user.plan,
    points: user.points,
    nextPointDate: user.nextPointDate,
  };
}

function paidPeriodOpen(user: YearlyUsageResetUser, now: Date) {
  return Boolean(user.nextBillingDate && user.nextBillingDate.getTime() > now.getTime());
}

/** 해지 예약은 이용 기간이 남아 있으면 지급한다. 기간이 끝났거나 해지된 회원은 제외한다. */
export function yearlyUsageResetBlockReason(
  user: YearlyUsageResetUser,
  now = new Date(),
): string | null {
  if (user.plan !== 'YEARLY') return '연간 플랜이 아닙니다.';
  const periodOpen = paidPeriodOpen(user, now);
  const reservedStillPaid =
    user.cancelAtPeriodEnd && user.subscriptionStatus !== 'canceled' && periodOpen;
  const normalPaid =
    !user.cancelAtPeriodEnd && user.subscriptionStatus !== 'canceled' && periodOpen;
  if (!reservedStillPaid && !normalPaid) return '유료 이용 기간이 종료되었습니다.';
  if (user.nextPointDate && user.nextPointDate.getTime() > now.getTime()) {
    return '월간 지급일이 아직 도래하지 않았습니다.';
  }
  return null;
}

export async function tryResetYearlyMonthlyUsage(
  user: YearlyUsageResetUser,
  now = new Date(),
): Promise<YearlyUsageResetResult> {
  const blocked = yearlyUsageResetBlockReason(user, now);
  if (blocked) {
    return {
      status: blocked.includes('지급일') ? 'not_due' : 'not_eligible',
      user: snapshot(user),
      reason: blocked,
    };
  }

  const anchor = user.nextPointDate ?? now;
  const nextPointDate = nextFutureMonthlyDate(anchor, now);
  const historyChange = PAID_MONTHLY_POINTS - user.points;

  const txResult = await prisma.$transaction(async (tx) => {
    const updateResult = await tx.user.updateMany({
      where: {
        id: user.id,
        plan: 'YEARLY',
        subscriptionStatus: { not: 'canceled' },
        nextBillingDate: { gt: now },
        OR: [{ nextPointDate: null }, { nextPointDate: { lte: now } }],
      },
      data: {
        points: PAID_MONTHLY_POINTS,
        nextPointDate,
      },
    });
    if (updateResult.count === 0) return { granted: false as const };
    if (historyChange !== 0) {
      await tx.pointHistory.create({
        data: {
          userId: user.id,
          change: historyChange,
          reason: YEARLY_MONTHLY_USAGE_RESET_REASON,
        },
      });
    }
    const updated = await tx.user.findUnique({
      where: { id: user.id },
      select: { id: true, email: true, plan: true, points: true, nextPointDate: true },
    });
    return { granted: true as const, updated };
  });

  if (!txResult.granted) {
    const fresh = await prisma.user.findUnique({
      where: { id: user.id },
      select: { id: true, email: true, plan: true, points: true, nextPointDate: true },
    });
    if (!fresh) throw new Error('사용자를 찾을 수 없습니다.');
    return { status: 'already_granted', user: fresh };
  }

  if (!txResult.updated) throw new Error('사용자를 찾을 수 없습니다.');
  return {
    status: 'granted',
    grantedAmount: PAID_MONTHLY_POINTS,
    user: txResult.updated,
  };
}
