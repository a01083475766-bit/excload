import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import { prisma } from '@/app/lib/prisma';
import { isOrderWorkspaceSyncServerEnabled } from '@/app/lib/order-workspace/flags';
import { isUserInSyncAudience } from '@/app/lib/sync-audience/audience';

export function orderWorkspaceDisabled() {
  return NextResponse.json({ error: 'disabled' }, { status: 404 });
}

export async function requireOrderWorkspaceUserId(): Promise<
  { userId: string } | { response: NextResponse }
> {
  if (!isOrderWorkspaceSyncServerEnabled()) return { response: orderWorkspaceDisabled() };
  const session = await getServerSession(authOptions);
  const email = session?.user?.email;
  if (!email) return { response: NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 }) };
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });
  if (!user) return { response: NextResponse.json({ error: '사용자를 찾을 수 없습니다.' }, { status: 404 }) };
  if (!isUserInSyncAudience({ id: user.id, email: user.email })) {
    return { response: orderWorkspaceDisabled() };
  }
  return { userId: user.id };
}

export function orderWorkspaceErrorResponse(error: unknown): NextResponse {
  const name = error instanceof Error ? error.name : 'error';
  console.error('[order-workspace] request failed', name);
  if (name === 'OrderWorkspaceConflictError') {
    return NextResponse.json({ error: 'conflict' }, { status: 409 });
  }
  if (name === 'OrderWorkspaceStaleError') {
    return NextResponse.json({ error: 'stale' }, { status: 409 });
  }
  if (name === 'OrderExportPaymentError') {
    return NextResponse.json({ error: 'points' }, { status: 402 });
  }
  if (name === 'OrderWorkspaceInputError') {
    return NextResponse.json({ error: 'invalid' }, { status: 400 });
  }
  if (name === 'OrderWorkspaceLimitError') {
    return NextResponse.json({ error: 'limit' }, { status: 413 });
  }
  if (name === 'OrderWorkspaceKeyError') {
    return NextResponse.json({ error: 'unreadable' }, { status: 409 });
  }
  return NextResponse.json({ error: 'failed' }, { status: 500 });
}
