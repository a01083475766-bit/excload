import { Prisma } from '@prisma/client';
import { prisma } from '@/app/lib/prisma';
import {
  OrderWorkspaceConflictError,
  OrderWorkspaceLimitError,
} from '@/app/lib/order-workspace/service';
import type { OrderWorkspaceStore, OrderWorkspaceTx, StoredOrderRow } from '@/app/lib/order-workspace/store';

type Tx = Prisma.TransactionClient;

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

function adapt(tx: Tx): OrderWorkspaceTx {
  return {
    async lockWorkspace(userId, kind) {
      const locked = await tx.$queryRaw<
        { id: string; cursor: number; generation: number; retainedCursor: number }[]
      >`
        SELECT id, cursor, generation, "retainedCursor"
        FROM "UserOrderWorkspace"
        WHERE "userId" = ${userId} AND kind = ${kind}
        FOR UPDATE
      `;
      if (locked[0]) return locked[0];
      await tx.userOrderWorkspace.create({ data: { userId, kind } });
      const created = await tx.$queryRaw<
        { id: string; cursor: number; generation: number; retainedCursor: number }[]
      >`
        SELECT id, cursor, generation, "retainedCursor"
        FROM "UserOrderWorkspace"
        WHERE "userId" = ${userId} AND kind = ${kind}
        FOR UPDATE
      `;
      if (!created[0]) throw new Error('order workspace lock failed');
      return created[0];
    },
    async findRequest(userId, requestId) {
      const found = await tx.userOrderRequest.findUnique({
        where: { userId_requestId: { userId, requestId } },
      });
      return found ? { payloadHash: found.payloadHash, resultJson: found.resultJson } : null;
    },
    async saveRequest(input) {
      await tx.userOrderRequest.create({ data: input });
    },
    async countActive(workspaceId) {
      return tx.userOrderRow.count({ where: { workspaceId, deletedAt: null } });
    },
    async sumBytes(workspaceId) {
      const rows = await tx.userOrderRow.findMany({
        where: { workspaceId, deletedAt: null },
        select: { rowCiphertext: true, customCiphertext: true },
      });
      return rows.reduce(
        (sum, row) => sum + (row.rowCiphertext?.length ?? 0) + (row.customCiphertext?.length ?? 0),
        0,
      );
    },
    async findRows(workspaceId, rowIds) {
      if (rowIds.length === 0) return [];
      const rows = await tx.userOrderRow.findMany({
        where: { workspaceId, id: { in: [...rowIds] } },
      });
      return rows.map(mapRow);
    },
    async insertRow(input) {
      await tx.userOrderRow.create({
        data: {
          id: input.rowId,
          userId: input.userId,
          workspaceId: input.workspaceId,
          batchRequestId: input.batchRequestId,
          rowCiphertext: input.rowCiphertext,
          rowIv: input.rowIv,
          rowAuthTag: input.rowAuthTag,
          customCiphertext: input.customCiphertext,
          customIv: input.customIv,
          customAuthTag: input.customAuthTag,
          encryptionKeyVersion: input.encryptionKeyVersion,
          revision: input.revision,
          changeCursor: input.changeCursor,
          deletedAt: input.deletedAt,
          expiresAt: input.expiresAt,
        },
      });
    },
    async updateRow(workspaceId, rowId, expectedRevision, data) {
      const updated = await tx.userOrderRow.updateMany({
        where: { id: rowId, workspaceId, revision: expectedRevision, deletedAt: null },
        data: {
          revision: data.revision,
          changeCursor: data.changeCursor,
          deletedAt: data.deletedAt,
          expiresAt: data.expiresAt,
          batchRequestId: data.batchRequestId,
          rowCiphertext: data.rowCiphertext,
          rowIv: data.rowIv,
          rowAuthTag: data.rowAuthTag,
          customCiphertext: data.customCiphertext,
          customIv: data.customIv,
          customAuthTag: data.customAuthTag,
          encryptionKeyVersion: data.encryptionKeyVersion,
        },
      });
      return updated.count === 1;
    },
    async listChanges(workspaceId, since) {
      const rows = await tx.userOrderRow.findMany({
        where:
          since == null
            ? { workspaceId }
            : { workspaceId, changeCursor: { gt: since } },
        orderBy: { changeCursor: 'asc' },
      });
      return rows.map(mapRow);
    },
    async readCursor(workspaceId) {
      const found = await tx.userOrderWorkspace.findUnique({ where: { id: workspaceId } });
      return found?.cursor ?? 0;
    },
    async bumpCursor(workspaceId) {
      const locked = await tx.$queryRaw<{ cursor: number }[]>`
        SELECT cursor FROM "UserOrderWorkspace" WHERE id = ${workspaceId} FOR UPDATE
      `;
      const next = (locked[0]?.cursor ?? 0) + 1;
      await tx.userOrderWorkspace.update({
        where: { id: workspaceId },
        data: { cursor: next },
      });
      return next;
    },
    async findDispositions(rowIds) {
      if (rowIds.length === 0) return [];
      return tx.userOrderDisposition.findMany({
        where: { rowId: { in: [...rowIds] } },
        select: { rowId: true },
      });
    },
    async saveDisposition(input) {
      await tx.userOrderDisposition.create({
        data: {
          rowId: input.rowId,
          userId: input.userId,
          workspaceId: input.workspaceId,
          reason: input.reason,
          exportId: input.exportId ?? null,
        },
      });
    },
    async listDispositions(workspaceId) {
      return tx.userOrderDisposition.findMany({
        where: { workspaceId },
        select: { rowId: true },
      });
    },
    async listRequestResults(workspaceId) {
      const found = await tx.userOrderRequest.findMany({
        where: { workspaceId },
        select: { resultJson: true },
      });
      return found.map((item) => item.resultJson);
    },
    async noteRetainedCursor(workspaceId, cursor) {
      await tx.userOrderWorkspace.update({
        where: { id: workspaceId },
        data: {
          retainedCursor: cursor,
          generation: { increment: 1 },
        },
      });
    },
  };
}

function retryable(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  const message = error instanceof Error ? error.message : '';
  return (
    code === 'P2034' ||
    code === 'P2002' ||
    code === '40001' ||
    message.includes('could not serialize') ||
    message.includes('40001')
  );
}

export function prismaOrderWorkspaceStore(): OrderWorkspaceStore {
  return {
    async transaction(work) {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        try {
          return await prisma.$transaction((tx) => work(adapt(tx)), {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          });
        } catch (error) {
          if (error instanceof OrderWorkspaceConflictError || error instanceof OrderWorkspaceLimitError) {
            throw error;
          }
          if (attempt === 5 || !retryable(error)) throw error;
        }
      }
      throw new Error('order workspace transaction failed');
    },
    async purgeExpired(now, tombstoneUntil, options) {
      const batchSize = Math.max(1, options?.batchSize ?? 200);
      const requestRetentionDays = Math.max(1, options?.requestRetentionDays ?? 20);
      const deadlineMs = options?.deadlineMs;
      const pastDeadline = () =>
        typeof deadlineMs === 'number' && Number.isFinite(deadlineMs) && Date.now() >= deadlineMs;
      let removed = 0;
      let tombstoned = 0;
      let exportsDeleted = 0;
      let requestsDeleted = 0;
      let incomplete = false;

      for (;;) {
        if (pastDeadline()) {
          incomplete = true;
          break;
        }
        const expiredTombstones = await prisma.userOrderRow.findMany({
          where: { deletedAt: { not: null }, expiresAt: { lt: now } },
          select: { id: true, userId: true, workspaceId: true, changeCursor: true },
          take: batchSize,
          orderBy: { expiresAt: 'asc' },
        });
        if (expiredTombstones.length === 0) break;
        await prisma.userOrderDisposition.createMany({
          data: expiredTombstones.map((row) => ({
            rowId: row.id,
            userId: row.userId,
            workspaceId: row.workspaceId,
            reason: 'deleted',
          })),
          skipDuplicates: true,
        });
        const deleted = await prisma.userOrderRow.deleteMany({
          where: {
            id: { in: expiredTombstones.map((row) => row.id) },
            deletedAt: { not: null },
            expiresAt: { lt: now },
          },
        });
        removed += deleted.count;
        const maxByWorkspace = new Map<string, number>();
        for (const row of expiredTombstones) {
          maxByWorkspace.set(
            row.workspaceId,
            Math.max(maxByWorkspace.get(row.workspaceId) ?? 0, row.changeCursor),
          );
        }
        for (const [workspaceId, cursor] of maxByWorkspace) {
          await prisma.userOrderWorkspace.update({
            where: { id: workspaceId },
            data: { retainedCursor: cursor, generation: { increment: 1 } },
          });
        }
        if (expiredTombstones.length < batchSize) break;
      }

      for (;;) {
        if (pastDeadline()) {
          incomplete = true;
          break;
        }
        const expired = await prisma.userOrderRow.findMany({
          where: { deletedAt: null, expiresAt: { lt: now } },
          select: { id: true, workspaceId: true, userId: true },
          take: batchSize,
          orderBy: { expiresAt: 'asc' },
        });
        if (expired.length === 0) break;
        const byWorkspace = new Map<string, { ids: string[]; userId: string }>();
        for (const row of expired) {
          const found = byWorkspace.get(row.workspaceId) ?? { ids: [], userId: row.userId };
          found.ids.push(row.id);
          byWorkspace.set(row.workspaceId, found);
        }
        for (const [workspaceId, group] of byWorkspace) {
          const workspace = await prisma.userOrderWorkspace.update({
            where: { id: workspaceId },
            data: { cursor: { increment: 1 } },
          });
          const updated = await prisma.userOrderRow.updateMany({
            where: { id: { in: group.ids }, deletedAt: null, expiresAt: { lt: now } },
            data: {
              deletedAt: now,
              expiresAt: tombstoneUntil,
              changeCursor: workspace.cursor,
              rowCiphertext: null,
              rowIv: null,
              rowAuthTag: null,
              customCiphertext: null,
              customIv: null,
              customAuthTag: null,
            },
          });
          tombstoned += updated.count;
          if (updated.count > 0) {
            await prisma.userOrderDisposition.createMany({
              data: group.ids.map((rowId) => ({
                rowId,
                userId: group.userId,
                workspaceId,
                reason: 'deleted',
              })),
              skipDuplicates: true,
            });
          }
        }
        if (expired.length < batchSize) break;
      }

      for (;;) {
        if (pastDeadline()) {
          incomplete = true;
          break;
        }
        const expiredExports = await prisma.userOrderExport.findMany({
          where: { expiresAt: { lt: now } },
          select: { id: true },
          take: batchSize,
          orderBy: { expiresAt: 'asc' },
        });
        if (expiredExports.length === 0) break;
        const deletedExports = await prisma.userOrderExport.deleteMany({
          where: {
            id: { in: expiredExports.map((row) => row.id) },
            expiresAt: { lt: now },
          },
        });
        exportsDeleted += deletedExports.count;
        if (expiredExports.length < batchSize) break;
      }

      const requestCutoff = new Date(
        now.getTime() - requestRetentionDays * 24 * 60 * 60 * 1000,
      );
      for (;;) {
        if (pastDeadline()) {
          incomplete = true;
          break;
        }
        const oldRequests = await prisma.userOrderRequest.findMany({
          where: { createdAt: { lt: requestCutoff } },
          select: { id: true },
          take: batchSize,
          orderBy: { createdAt: 'asc' },
        });
        if (oldRequests.length === 0) break;
        const deletedRequests = await prisma.userOrderRequest.deleteMany({
          where: {
            id: { in: oldRequests.map((row) => row.id) },
            createdAt: { lt: requestCutoff },
          },
        });
        requestsDeleted += deletedRequests.count;
        if (oldRequests.length < batchSize) break;
      }

      return { tombstoned, removed, exportsDeleted, requestsDeleted, incomplete };
    },
  };
}
