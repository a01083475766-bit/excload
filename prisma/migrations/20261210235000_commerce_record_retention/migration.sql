-- 회원 탈퇴 후에도 결제·취소·환불 원장과 계약 스냅샷을 남긴다.
-- 로그인 계정과의 연결만 끊고, 이메일·이름은 별도 테이블의 암호문으로만 보관한다.
-- 빌링키 컬럼은 추가하지 않는다. 기존 원장 행은 삭제하지 않는다.

ALTER TABLE "Payment" ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE "Payment" ADD COLUMN "retentionSubjectId" TEXT;
ALTER TABLE "Payment" ADD COLUMN "retainUntil" TIMESTAMP(3);

ALTER TABLE "PaymentCancellation" ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE "PaymentCancellation" ADD COLUMN "retentionSubjectId" TEXT;
ALTER TABLE "PaymentCancellation" ADD COLUMN "retainUntil" TIMESTAMP(3);

ALTER TABLE "RefundRequest" ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE "RefundRequest" ADD COLUMN "retentionSubjectId" TEXT;
ALTER TABLE "RefundRequest" ADD COLUMN "retainUntil" TIMESTAMP(3);
ALTER TABLE "RefundRequest" ADD COLUMN "disputeTextRetainUntil" TIMESTAMP(3);

CREATE TABLE "CommerceRetentionSubject" (
    "id" TEXT NOT NULL,
    "subjectKey" TEXT NOT NULL,
    "emailSeal" TEXT NOT NULL,
    "nameSeal" TEXT,
    "withdrawnAt" TIMESTAMP(3),
    "purgedAt" TIMESTAMP(3) NOT NULL,
    "retainUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommerceRetentionSubject_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CommerceContractRecord" (
    "id" TEXT NOT NULL,
    "retentionSubjectId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "provider" TEXT,
    "plan" TEXT,
    "status" TEXT,
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "externalSubscriptionId" TEXT,
    "contractedAt" TIMESTAMP(3) NOT NULL,
    "retainUntil" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommerceContractRecord_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CommerceRetentionSubject_subjectKey_key" ON "CommerceRetentionSubject"("subjectKey");
CREATE INDEX "CommerceRetentionSubject_retainUntil_idx" ON "CommerceRetentionSubject"("retainUntil");
CREATE UNIQUE INDEX "CommerceContractRecord_sourceId_key" ON "CommerceContractRecord"("sourceId");
CREATE INDEX "CommerceContractRecord_retentionSubjectId_idx" ON "CommerceContractRecord"("retentionSubjectId");
CREATE INDEX "CommerceContractRecord_retainUntil_idx" ON "CommerceContractRecord"("retainUntil");

CREATE INDEX "Payment_retentionSubjectId_idx" ON "Payment"("retentionSubjectId");
CREATE INDEX "Payment_retainUntil_idx" ON "Payment"("retainUntil");
CREATE INDEX "PaymentCancellation_retentionSubjectId_idx" ON "PaymentCancellation"("retentionSubjectId");
CREATE INDEX "PaymentCancellation_retainUntil_idx" ON "PaymentCancellation"("retainUntil");
CREATE INDEX "RefundRequest_retentionSubjectId_idx" ON "RefundRequest"("retentionSubjectId");
CREATE INDEX "RefundRequest_retainUntil_idx" ON "RefundRequest"("retainUntil");

ALTER TABLE "Payment" ADD CONSTRAINT "Payment_retentionSubjectId_fkey" FOREIGN KEY ("retentionSubjectId") REFERENCES "CommerceRetentionSubject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentCancellation" ADD CONSTRAINT "PaymentCancellation_retentionSubjectId_fkey" FOREIGN KEY ("retentionSubjectId") REFERENCES "CommerceRetentionSubject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_retentionSubjectId_fkey" FOREIGN KEY ("retentionSubjectId") REFERENCES "CommerceRetentionSubject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CommerceContractRecord" ADD CONSTRAINT "CommerceContractRecord_retentionSubjectId_fkey" FOREIGN KEY ("retentionSubjectId") REFERENCES "CommerceRetentionSubject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CommerceRetentionSubject" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CommerceContractRecord" ENABLE ROW LEVEL SECURITY;
