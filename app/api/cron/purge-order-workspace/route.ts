/**
 * 만료된 공통 주문·히스토리 개인정보 정리.
 * Vercel Cron: GET/POST + Authorization: Bearer {CRON_SECRET}
 * 동기화 스위치·audience와 무관하게 만료 데이터만 정리한다.
 * 운영 일정 등록은 별도 승인 후에 한다.
 */
import { NextRequest, NextResponse } from 'next/server';
import { authorizeCron } from '@/app/lib/cron/authorize-cron';
import { prismaOrderWorkspaceStore } from '@/app/lib/order-workspace/prisma-db';
import { purgeExpiredOrderRows } from '@/app/lib/order-workspace/service';

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await purgeExpiredOrderRows(prismaOrderWorkspaceStore());
    console.info(
      '[cron/purge-order-workspace]',
      'tombstoned=',
      result.tombstoned,
      'removed=',
      result.removed,
      'exportsDeleted=',
      result.exportsDeleted,
      'requestsDeleted=',
      result.requestsDeleted,
      'incomplete=',
      result.incomplete,
    );
    return NextResponse.json({
      success: true,
      tombstoned: result.tombstoned,
      removed: result.removed,
      exportsDeleted: result.exportsDeleted,
      requestsDeleted: result.requestsDeleted,
      incomplete: result.incomplete,
    });
  } catch (error) {
    console.error(
      '[cron/purge-order-workspace]',
      error instanceof Error ? error.name : 'failed',
    );
    return NextResponse.json({ success: false, error: 'purge failed' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  return GET(request);
}
