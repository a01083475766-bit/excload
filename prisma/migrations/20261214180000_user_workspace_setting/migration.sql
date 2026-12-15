-- 계정별 등록정보 동기화. 주문 행은 이 테이블에 넣지 않는다.
-- PostgreSQL: Prisma Migrate는 기본적으로 트랜잭션으로 감싸지 않음 → 명시적 BEGIN/COMMIT.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "UserWorkspaceSetting" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "payloadCiphertext" TEXT,
    "payloadIv" TEXT,
    "payloadAuthTag" TEXT,
    "encryptionKeyVersion" INTEGER NOT NULL DEFAULT 1,
    "payloadHash" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "lastRequestId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "UserWorkspaceSetting_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UserWorkspaceSetting_userId_key_key" ON "UserWorkspaceSetting"("userId", "key");
CREATE INDEX "UserWorkspaceSetting_userId_idx" ON "UserWorkspaceSetting"("userId");

ALTER TABLE "UserWorkspaceSetting" ADD CONSTRAINT "UserWorkspaceSetting_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 앱은 postgres 역할로 접속해 RLS를 우회한다. Data API 역할은 정책이 없으면 거부된다.
ALTER TABLE "UserWorkspaceSetting" ENABLE ROW LEVEL SECURITY;

COMMIT;
