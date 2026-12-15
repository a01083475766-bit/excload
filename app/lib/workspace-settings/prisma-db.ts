import { prisma } from '@/app/lib/prisma';
import type { WorkspaceSettingRecord, WorkspaceSettingsDb } from '@/app/lib/workspace-settings/service';

type SettingRow = {
  key: string;
  revision: number;
  lastRequestId: string | null;
  deletedAt: Date | null;
  payloadHash: string | null;
  payloadCiphertext: string | null;
  payloadIv: string | null;
  payloadAuthTag: string | null;
  encryptionKeyVersion: number;
};

function toRecord(row: SettingRow): WorkspaceSettingRecord {
  return {
    key: row.key,
    revision: row.revision,
    lastRequestId: row.lastRequestId,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    payloadHash: row.payloadHash,
    payloadCiphertext: row.payloadCiphertext,
    payloadIv: row.payloadIv,
    payloadAuthTag: row.payloadAuthTag,
    encryptionKeyVersion: row.encryptionKeyVersion,
  };
}

export function prismaWorkspaceSettingsDb(): WorkspaceSettingsDb {
  return {
    async findMany({ where }) {
      const rows = await prisma.userWorkspaceSetting.findMany({ where: { userId: where.userId } });
      return rows.map(toRecord);
    },
    async findUnique({ where }) {
      const row = await prisma.userWorkspaceSetting.findUnique({ where });
      return row ? toRecord(row) : null;
    },
    async create({ data }) {
      const row = await prisma.userWorkspaceSetting.create({ data: data as never });
      return toRecord(row);
    },
    async update({ where, data }) {
      const row = await prisma.userWorkspaceSetting.update({ where, data: data as never });
      return toRecord(row);
    },
    async compareAndSet({ where, data }) {
      return prisma.$transaction(async (tx) => {
        const updated = await tx.userWorkspaceSetting.updateMany({
          where: { userId: where.userId, key: where.key, revision: where.revision },
          data: data as never,
        });
        if (updated.count !== 1) return null;
        const row = await tx.userWorkspaceSetting.findUnique({
          where: { userId_key: { userId: where.userId, key: where.key } },
        });
        return row ? toRecord(row) : null;
      });
    },
  };
}
