import { NextResponse } from 'next/server';
import { prisma } from '@/app/lib/prisma';
import { isOrderExportServerEnabled } from '@/app/lib/order-workspace/flags';
import {
  orderWorkspaceDisabled,
  orderWorkspaceErrorResponse,
  requireOrderWorkspaceUserId,
} from '@/app/lib/order-workspace/http';
import type { CourierExportInput } from '@/app/lib/order-workspace/export-service';
import { commitCourierExportForUser } from '@/app/lib/order-workspace/prisma-export';

export async function GET() {
  if (!isOrderExportServerEnabled()) return orderWorkspaceDisabled();
  const auth = await requireOrderWorkspaceUserId();
  if ('response' in auth) return auth.response;
  const now = new Date();
  const rows = await prisma.userOrderExport.findMany({
    where: { userId: auth.userId, expiresAt: { gt: now } },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      fileName: true,
      templateLabel: true,
      orderCount: true,
      pointsCharged: true,
      createdAt: true,
      expiresAt: true,
    },
  });
  return NextResponse.json({
    exports: rows.map((row) => ({
      id: row.id,
      fileName: row.fileName,
      templateLabel: row.templateLabel,
      orderCount: row.orderCount,
      pointsCharged: row.pointsCharged,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
    })),
  });
}

export async function POST(request: Request) {
  if (!isOrderExportServerEnabled()) return orderWorkspaceDisabled();
  const auth = await requireOrderWorkspaceUserId();
  if ('response' in auth) return auth.response;
  let body: Partial<CourierExportInput> & { userId?: string };
  try {
    body = (await request.json()) as Partial<CourierExportInput> & { userId?: string };
  } catch {
    return NextResponse.json({ error: 'invalid' }, { status: 400 });
  }
  if ('userId' in body || 'points' in body || 'pointsCharged' in body) {
    return NextResponse.json({ error: 'invalid' }, { status: 400 });
  }
  try {
    const result = await commitCourierExportForUser(auth.userId, {
      requestId: String(body.requestId ?? ''),
      fileName: String(body.fileName ?? ''),
      templateLabel: String(body.templateLabel ?? ''),
      courierHeaders: Array.isArray(body.courierHeaders) ? body.courierHeaders.map(String) : [],
      mappedBaseHeaders: Array.isArray(body.mappedBaseHeaders)
        ? body.mappedBaseHeaders.map((header) => (header == null ? null : String(header)))
        : [],
      fixedInput:
        body.fixedInput && typeof body.fixedInput === 'object' && !Array.isArray(body.fixedInput)
          ? Object.fromEntries(
              Object.entries(body.fixedInput).map(([key, value]) => [key, String(value ?? '')]),
            )
          : {},
      rows: Array.isArray(body.rows)
        ? body.rows.map((row) => ({
            rowId: String(row?.rowId ?? ''),
            expectedRevision: Number(row?.expectedRevision ?? 0),
          }))
        : [],
      outputOverrides:
        body.outputOverrides && typeof body.outputOverrides === 'object'
          ? (body.outputOverrides as CourierExportInput['outputOverrides'])
          : {},
    });
    return NextResponse.json(result);
  } catch (error) {
    return orderWorkspaceErrorResponse(error);
  }
}
