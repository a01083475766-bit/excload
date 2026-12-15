import { NextResponse } from 'next/server';
import {
  orderWorkspaceErrorResponse,
  requireOrderWorkspaceUserId,
} from '@/app/lib/order-workspace/http';
import { prismaOrderWorkspaceStore } from '@/app/lib/order-workspace/prisma-db';
import type { OrderMutationInput } from '@/app/lib/order-workspace/policy';
import { mutateOrderWorkspace } from '@/app/lib/order-workspace/service';

export async function POST(request: Request) {
  const auth = await requireOrderWorkspaceUserId();
  if ('response' in auth) return auth.response;
  let body: Partial<OrderMutationInput> & { userId?: string };
  try {
    body = (await request.json()) as Partial<OrderMutationInput> & { userId?: string };
  } catch {
    return NextResponse.json({ error: 'invalid' }, { status: 400 });
  }
  if ('userId' in body) {
    return NextResponse.json({ error: 'invalid' }, { status: 400 });
  }
  try {
    const result = await mutateOrderWorkspace(prismaOrderWorkspaceStore(), auth.userId, {
      kind: String(body.kind ?? ''),
      requestId: String(body.requestId ?? ''),
      operation: body.operation as OrderMutationInput['operation'],
      rows: Array.isArray(body.rows) ? body.rows : [],
      issuedAt: typeof body.issuedAt === 'string' ? body.issuedAt : undefined,
      workspaceGeneration:
        typeof body.workspaceGeneration === 'number' ? body.workspaceGeneration : undefined,
    });
    return NextResponse.json(result);
  } catch (error) {
    return orderWorkspaceErrorResponse(error);
  }
}
