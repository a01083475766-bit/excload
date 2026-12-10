-- 최초 승인 원장은 유지하고 취소 금액만 별도 기록한다.
-- 운영에 이미 있는 RefundRequest 컬럼과 겹치지 않는 컬럼만 추가한다.

ALTER TABLE "RefundRequest" ADD COLUMN "customerReason" TEXT;
ALTER TABLE "RefundRequest" ADD COLUMN "reviewedBy" TEXT;

CREATE INDEX "RefundRequest_userId_status_idx" ON "RefundRequest"("userId", "status");
CREATE INDEX "RefundRequest_paymentId_status_idx" ON "RefundRequest"("paymentId", "status");

CREATE TABLE "PaymentCancellation" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "refundRequestId" TEXT,
    "provider" TEXT NOT NULL,
    "cancelAmount" INTEGER NOT NULL,
    "reason" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "tossTransactionKey" TEXT,
    "status" TEXT NOT NULL,
    "balanceAmount" INTEGER,
    "requestedBy" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "PaymentCancellation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaymentCancellation_idempotencyKey_key" ON "PaymentCancellation"("idempotencyKey");
CREATE INDEX "PaymentCancellation_paymentId_status_idx" ON "PaymentCancellation"("paymentId", "status");
CREATE INDEX "PaymentCancellation_userId_createdAt_idx" ON "PaymentCancellation"("userId", "createdAt");

ALTER TABLE "PaymentCancellation" ENABLE ROW LEVEL SECURITY;
