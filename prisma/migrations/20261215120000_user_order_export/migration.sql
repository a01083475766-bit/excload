-- 공통 다운로드와 개인정보 없는 처리 기록. 기존 주문 작업공간 마이그레이션은 수정하지 않는다.
-- PostgreSQL: Prisma Migrate는 기본적으로 트랜잭션으로 감싸지 않음 → 명시적 BEGIN/COMMIT.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "UserOrderWorkspace" ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "UserOrderWorkspace" ADD COLUMN "retainedCursor" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "UserOrderDisposition" (
    "rowId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "exportId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserOrderDisposition_pkey" PRIMARY KEY ("rowId")
);

CREATE TABLE "UserOrderExport" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "templateLabel" TEXT NOT NULL,
    "orderCount" INTEGER NOT NULL,
    "pointsCharged" INTEGER NOT NULL,
    "pointHistoryId" TEXT,
    "snapshotCiphertext" TEXT NOT NULL,
    "snapshotIv" TEXT NOT NULL,
    "snapshotAuthTag" TEXT NOT NULL,
    "encryptionKeyVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserOrderExport_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "UserOrderExportItem" (
    "exportId" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,

    CONSTRAINT "UserOrderExportItem_pkey" PRIMARY KEY ("exportId","rowId")
);

CREATE INDEX "UserOrderDisposition_workspaceId_idx" ON "UserOrderDisposition"("workspaceId");
CREATE INDEX "UserOrderDisposition_userId_idx" ON "UserOrderDisposition"("userId");
CREATE UNIQUE INDEX "UserOrderExport_userId_requestId_key" ON "UserOrderExport"("userId", "requestId");
CREATE INDEX "UserOrderExport_userId_createdAt_idx" ON "UserOrderExport"("userId", "createdAt");
CREATE INDEX "UserOrderExport_expiresAt_idx" ON "UserOrderExport"("expiresAt");
CREATE INDEX "UserOrderExportItem_rowId_idx" ON "UserOrderExportItem"("rowId");

ALTER TABLE "UserOrderDisposition" ADD CONSTRAINT "UserOrderDisposition_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserOrderDisposition" ADD CONSTRAINT "UserOrderDisposition_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "UserOrderWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserOrderExport" ADD CONSTRAINT "UserOrderExport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserOrderExport" ADD CONSTRAINT "UserOrderExport_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "UserOrderWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserOrderExportItem" ADD CONSTRAINT "UserOrderExportItem_exportId_fkey" FOREIGN KEY ("exportId") REFERENCES "UserOrderExport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "UserOrderDisposition" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "UserOrderExport" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "UserOrderExportItem" ENABLE ROW LEVEL SECURITY;

COMMIT;
