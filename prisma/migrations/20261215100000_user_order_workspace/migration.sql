-- 계정별 공통 주문 작업공간. 등록정보 테이블과 분리하고 주문 행은 암호화한다.
-- PostgreSQL: Prisma Migrate는 기본적으로 트랜잭션으로 감싸지 않음 → 명시적 BEGIN/COMMIT.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "UserOrderWorkspace" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "cursor" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserOrderWorkspace_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "UserOrderRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "resultJson" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserOrderRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "UserOrderRow" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "batchRequestId" TEXT NOT NULL,
    "rowCiphertext" TEXT,
    "rowIv" TEXT,
    "rowAuthTag" TEXT,
    "customCiphertext" TEXT,
    "customIv" TEXT,
    "customAuthTag" TEXT,
    "encryptionKeyVersion" INTEGER NOT NULL DEFAULT 1,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "changeCursor" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserOrderRow_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UserOrderWorkspace_userId_kind_key" ON "UserOrderWorkspace"("userId", "kind");
CREATE INDEX "UserOrderWorkspace_userId_idx" ON "UserOrderWorkspace"("userId");
CREATE UNIQUE INDEX "UserOrderRequest_userId_requestId_key" ON "UserOrderRequest"("userId", "requestId");
CREATE INDEX "UserOrderRequest_workspaceId_idx" ON "UserOrderRequest"("workspaceId");
CREATE INDEX "UserOrderRow_workspaceId_changeCursor_idx" ON "UserOrderRow"("workspaceId", "changeCursor");
CREATE INDEX "UserOrderRow_userId_idx" ON "UserOrderRow"("userId");
CREATE INDEX "UserOrderRow_expiresAt_idx" ON "UserOrderRow"("expiresAt");

ALTER TABLE "UserOrderWorkspace" ADD CONSTRAINT "UserOrderWorkspace_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserOrderRequest" ADD CONSTRAINT "UserOrderRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserOrderRequest" ADD CONSTRAINT "UserOrderRequest_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "UserOrderWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserOrderRow" ADD CONSTRAINT "UserOrderRow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserOrderRow" ADD CONSTRAINT "UserOrderRow_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "UserOrderWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 앱은 postgres 역할로 접속해 RLS를 우회한다. Data API 역할은 정책이 없으면 거부된다.
ALTER TABLE "UserOrderWorkspace" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "UserOrderRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "UserOrderRow" ENABLE ROW LEVEL SECURITY;

COMMIT;
