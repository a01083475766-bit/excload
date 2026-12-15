import { NextResponse } from 'next/server';
import { prisma } from '@/app/lib/prisma';
import { decryptOrderPayload, orderRowAad } from '@/app/lib/order-workspace/crypto';
import { isOrderExportServerEnabled } from '@/app/lib/order-workspace/flags';
import {
  orderWorkspaceDisabled,
  orderWorkspaceErrorResponse,
  requireOrderWorkspaceUserId,
} from '@/app/lib/order-workspace/http';
import { OrderWorkspaceKeyError } from '@/app/lib/order-workspace/service';

export async function GET(
  _request: Request,
  context: { params: Promise<{ exportId: string }> },
) {
  if (!isOrderExportServerEnabled()) return orderWorkspaceDisabled();
  const auth = await requireOrderWorkspaceUserId();
  if ('response' in auth) return auth.response;
  const { exportId } = await context.params;
  try {
    const found = await prisma.userOrderExport.findFirst({
      where: { id: exportId, userId: auth.userId, expiresAt: { gt: new Date() } },
    });
    if (!found) return NextResponse.json({ error: 'missing' }, { status: 404 });
    const snapshot = JSON.parse(
      decryptOrderPayload(
        {
          ciphertext: found.snapshotCiphertext,
          iv: found.snapshotIv,
          authTag: found.snapshotAuthTag,
        },
        orderRowAad(auth.userId, found.workspaceId, found.id, 'export'),
      ),
    ) as { headers?: unknown; rows?: unknown };
    if (!Array.isArray(snapshot.headers) || !Array.isArray(snapshot.rows)) {
      throw new OrderWorkspaceKeyError();
    }
    return NextResponse.json({
      id: found.id,
      fileName: found.fileName,
      templateLabel: found.templateLabel,
      orderCount: found.orderCount,
      createdAt: found.createdAt.toISOString(),
      expiresAt: found.expiresAt.toISOString(),
      headers: snapshot.headers,
      rows: snapshot.rows,
    });
  } catch (error) {
    return orderWorkspaceErrorResponse(error);
  }
}
