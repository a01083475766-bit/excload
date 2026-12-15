import { Prisma } from '@prisma/client';
import { prisma } from '@/app/lib/prisma';
import { hasProEntitlement } from '@/app/lib/feedback-event/entitlement';
import { getEffectiveUserAccess } from '@/app/lib/entitlement/effective-access';
import { shouldChargeDownloadPointsForPlan } from '@/app/lib/open-beta-policy';
import { OrderExportPaymentError, type ExportTx } from '@/app/lib/order-workspace/export-service';
import { OrderWorkspaceConflictError } from '@/app/lib/order-workspace/service';
import type { StoredOrderRow } from '@/app/lib/order-workspace/store';

const DOWNLOAD_COST = 1000;

function mapRow(row: {
  id: string;
  revision: number;
  changeCursor: number;
  deletedAt: Date | null;
  expiresAt: Date;
  batchRequestId: string;
  rowCiphertext: string | null;
  rowIv: string | null;
  rowAuthTag: string | null;
  customCiphertext: string | null;
  customIv: string | null;
  customAuthTag: string | null;
  encryptionKeyVersion: number;
}): StoredOrderRow {
  return {
    rowId: row.id,
    revision: row.revision,
    changeCursor: row.changeCursor,
    deletedAt: row.deletedAt,
    expiresAt: row.expiresAt,
    batchRequestId: row.batchRequestId,
    rowCiphertext: row.rowCiphertext,
    rowIv: row.rowIv,
    rowAuthTag: row.rowAuthTag,
    customCiphertext: row.customCiphertext,
    customIv: row.customIv,
    customAuthTag: row.customAuthTag,
    encryptionKeyVersion: row.encryptionKeyVersion,
  };
}

function adapt(tx: Prisma.TransactionClient, hasPro: boolean): ExportTx {
  return {
    async lockWorkspace(userId) {
      const locked = await tx.$queryRaw<{ id: string; cursor: number }[]>`
        SELECT id, cursor FROM "UserOrderWorkspace"
        WHERE "userId" = ${userId} AND kind = 'courier'
        FOR UPDATE
      `;
      if (!locked[0]) throw new OrderWorkspaceConflictError();
      return locked[0];
    },
    async findRequest(userId, requestId) {
      const found = await tx.userOrderRequest.findUnique({
        where: { userId_requestId: { userId, requestId } },
      });
      return found ? { payloadHash: found.payloadHash, resultJson: found.resultJson } : null;
    },
    async findExport(userId, exportId) {
      const found = await tx.userOrderExport.findFirst({
        where: { id: exportId, userId },
      });
      if (!found) return null;
      return {
        fileName: found.fileName,
        templateLabel: found.templateLabel,
        workspaceId: found.workspaceId,
        snapshotCiphertext: found.snapshotCiphertext,
        snapshotIv: found.snapshotIv,
        snapshotAuthTag: found.snapshotAuthTag,
        pointsCharged: found.pointsCharged,
      };
    },
    async findRows(workspaceId, rowIds) {
      const rows = await tx.userOrderRow.findMany({
        where: { workspaceId, id: { in: rowIds } },
      });
      return rows.map(mapRow);
    },
    async findDispositions(rowIds) {
      if (rowIds.length === 0) return [];
      return tx.userOrderDisposition.findMany({
        where: { rowId: { in: rowIds } },
        select: { rowId: true },
      });
    },
    async bumpCursor(workspaceId) {
      const locked = await tx.$queryRaw<{ cursor: number }[]>`
        SELECT cursor FROM "UserOrderWorkspace" WHERE id = ${workspaceId} FOR UPDATE
      `;
      const next = (locked[0]?.cursor ?? 0) + 1;
      await tx.userOrderWorkspace.update({ where: { id: workspaceId }, data: { cursor: next } });
      return next;
    },
    async completeRow(workspaceId, rowId, expectedRevision, cursor, now) {
      const updated = await tx.userOrderRow.updateMany({
        where: { id: rowId, workspaceId, revision: expectedRevision, deletedAt: null },
        data: {
          revision: expectedRevision + 1,
          changeCursor: cursor,
          deletedAt: now,
          rowCiphertext: null,
          rowIv: null,
          rowAuthTag: null,
          customCiphertext: null,
          customIv: null,
          customAuthTag: null,
        },
      });
      return updated.count === 1;
    },
    async saveDisposition(input) {
      await tx.userOrderDisposition.create({
        data: {
          rowId: input.rowId,
          userId: input.userId,
          workspaceId: input.workspaceId,
          reason: 'exported',
          exportId: input.exportId,
        },
      });
    },
    async saveRequest(input) {
      await tx.userOrderRequest.create({ data: input });
    },
    async saveExport(input) {
      await tx.userOrderExport.create({
        data: {
          id: input.id,
          userId: input.userId,
          workspaceId: input.workspaceId,
          requestId: input.requestId,
          payloadHash: input.payloadHash,
          fileName: input.fileName,
          templateLabel: input.templateLabel,
          orderCount: input.orderCount,
          pointsCharged: input.pointsCharged,
          pointHistoryId: input.pointHistoryId,
          snapshotCiphertext: input.snapshotCiphertext,
          snapshotIv: input.snapshotIv,
          snapshotAuthTag: input.snapshotAuthTag,
          encryptionKeyVersion: input.encryptionKeyVersion,
          expiresAt: input.expiresAt,
          items: { create: input.items },
        },
      });
    },
    async charge(userId) {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { plan: true, points: true },
      });
      if (!user) throw new OrderWorkspaceConflictError();
      if (!shouldChargeDownloadPointsForPlan(user.plan, hasPro)) {
        return { charged: 0, pointHistoryId: null, points: user.points };
      }
      if (user.points < 1) throw new OrderExportPaymentError();
      const deduction = Math.min(user.points, DOWNLOAD_COST);
      const deducted = await tx.user.updateMany({
        where: { id: userId, points: { gte: deduction } },
        data: { points: { decrement: deduction } },
      });
      if (deducted.count !== 1) throw new OrderExportPaymentError();
      const history = await tx.pointHistory.create({
        data: { userId, change: -deduction, reason: 'DOWNLOAD_FILE' },
      });
      return { charged: deduction, pointHistoryId: history.id, points: user.points - deduction };
    },
  };
}

export async function commitCourierExportForUser(
  userId: string,
  input: Parameters<typeof import('@/app/lib/order-workspace/export-service').commitCourierExport>[2],
) {
  const access = await getEffectiveUserAccess(userId);
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, feedbackTrialEndsAt: true, adminTrialEndsAt: true },
  });
  const hasPro =
    access?.hasProAccess ??
    hasProEntitlement({
      plan: user?.plan ?? 'FREE',
      feedbackTrialEndsAt: user?.feedbackTrialEndsAt ?? null,
      adminTrialEndsAt: user?.adminTrialEndsAt,
      hasActiveVoucher: false,
    });
  const { commitCourierExport } = await import('@/app/lib/order-workspace/export-service');
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      return await prisma.$transaction(
        (tx) => commitCourierExport({ transaction: (work) => work(adapt(tx, hasPro)) }, userId, input),
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      const code = (error as { code?: string }).code;
      const message = error instanceof Error ? error.message : '';
      const retryable =
        code === 'P2034' ||
        code === 'P2002' ||
        code === '40001' ||
        message.includes('could not serialize') ||
        message.includes('40001');
      if (!retryable || attempt === 5) throw error;
    }
  }
  throw new OrderWorkspaceConflictError();
}
