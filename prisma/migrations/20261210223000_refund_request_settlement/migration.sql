ALTER TABLE "RefundRequest" ADD COLUMN "settlement" TEXT;

CREATE UNIQUE INDEX "PaymentCancellation_refundRequestId_key" ON "PaymentCancellation"("refundRequestId");
