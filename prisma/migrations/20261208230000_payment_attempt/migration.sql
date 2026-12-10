-- 결제 시도 기록. 기존 Payment 성공 원장은 유지한다.
-- 운영 적용은 별도 승인 후에만 한다.

ALTER TABLE "User" ADD COLUMN "paymentFailureClass" TEXT;
ALTER TABLE "User" ADD COLUMN "nextBillingDate" TIMESTAMP(3);

CREATE UNIQUE INDEX "Payment_tossOrderId_key" ON "Payment"("tossOrderId");

CREATE TABLE "PaymentAttempt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "attemptType" TEXT NOT NULL,
    "plan" TEXT,
    "resultingPlan" TEXT,
    "amount" INTEGER,
    "orderId" TEXT,
    "idempotencyKey" TEXT,
    "billingCycleKey" TEXT,
    "billingKeyForRecovery" TEXT,
    "authKeyHash" TEXT,
    "stage" TEXT NOT NULL DEFAULT 'CREATED',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "failureClass" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "tossPaymentKey" TEXT,
    "parentAttemptId" TEXT,
    "scheduledNextPointDate" TIMESTAMP(3),
    "scheduledNextBillingDate" TIMESTAMP(3),
    "reconcileCount" INTEGER NOT NULL DEFAULT 0,
    "lastReconcileAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PaymentAlertDispatch" (
    "alertKey" TEXT NOT NULL,
    "lastSentAt" TIMESTAMP(3) NOT NULL,
    "suppressedCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PaymentAlertDispatch_pkey" PRIMARY KEY ("alertKey")
);

CREATE UNIQUE INDEX "PaymentAttempt_orderId_key" ON "PaymentAttempt"("orderId");
CREATE UNIQUE INDEX "PaymentAttempt_idempotencyKey_key" ON "PaymentAttempt"("idempotencyKey");
CREATE UNIQUE INDEX "PaymentAttempt_billingCycleKey_key" ON "PaymentAttempt"("billingCycleKey");
CREATE INDEX "PaymentAttempt_userId_createdAt_idx" ON "PaymentAttempt"("userId", "createdAt");
CREATE INDEX "PaymentAttempt_status_createdAt_idx" ON "PaymentAttempt"("status", "createdAt");
CREATE INDEX "PaymentAttempt_attemptType_status_idx" ON "PaymentAttempt"("attemptType", "status");
CREATE INDEX "PaymentAttempt_errorCode_idx" ON "PaymentAttempt"("errorCode");
CREATE INDEX "PaymentAttempt_userId_authKeyHash_idx" ON "PaymentAttempt"("userId", "authKeyHash");

ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
