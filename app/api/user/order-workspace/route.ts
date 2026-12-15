import { NextResponse } from 'next/server';
import {
  orderWorkspaceErrorResponse,
  requireOrderWorkspaceUserId,
} from '@/app/lib/order-workspace/http';
import { prismaOrderWorkspaceStore } from '@/app/lib/order-workspace/prisma-db';
import { COURIER_WORKSPACE_KIND } from '@/app/lib/order-workspace/crypto';
import { listOrderWorkspace } from '@/app/lib/order-workspace/service';

export async function GET(request: Request) {
  const auth = await requireOrderWorkspaceUserId();
  if ('response' in auth) return auth.response;
  const url = new URL(request.url);
  const kind = url.searchParams.get('kind') ?? COURIER_WORKSPACE_KIND;
  const cursorRaw = url.searchParams.get('cursor');
  const since = cursorRaw == null || cursorRaw === '' ? null : Number(cursorRaw);
  if (since != null && (!Number.isInteger(since) || since < 0)) {
    return NextResponse.json({ error: 'invalid' }, { status: 400 });
  }
  try {
    const listed = await listOrderWorkspace(prismaOrderWorkspaceStore(), auth.userId, kind, since);
    return NextResponse.json(listed);
  } catch (error) {
    return orderWorkspaceErrorResponse(error);
  }
}
