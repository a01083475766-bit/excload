export interface RefundUsageEvent {
  change: number;
  reason: string;
  createdAt: Date;
}

export interface RefundUsageReview {
  paidAt: string;
  requestedAt: string;
  elapsedDays: number;
  amount: number;
  refundedAmount: number;
  remainingAmount: number;
  consumedPoints: number;
  textConvertCount: number;
  downloadCount: number;
  otherUsageCount: number;
  orderSyncBatches: number;
  shipmentUploads: number;
  courierDownloads: number;
  notCollected: string[];
}

function isUsageEvent(row: RefundUsageEvent): boolean {
  if (row.change >= 0) return false;
  if (row.reason === 'REFUND_REQUEST_HOLD') return false;
  if (row.reason.startsWith('REFUND_REQUEST_RESTORE:')) return false;
  return true;
}

/** 결제 시각 이후 원장에 실제로 남은 사용 기록만 집계한다. 없는 기록은 횟수로 만들지 않는다. */
export function summarizeRefundUsage(input: {
  paidAt: Date;
  requestedAt: Date;
  amount: number;
  refundedAmount: number;
  history: RefundUsageEvent[];
  orderSyncBatches: number;
  shipmentUploads: number;
  courierDownloads: number;
}): RefundUsageReview {
  const afterPayment = input.history.filter(
    (row) =>
      row.createdAt.getTime() > input.paidAt.getTime() &&
      row.createdAt.getTime() <= input.requestedAt.getTime() &&
      isUsageEvent(row)
  );
  const elapsedMs = input.requestedAt.getTime() - input.paidAt.getTime();
  return {
    paidAt: input.paidAt.toISOString(),
    requestedAt: input.requestedAt.toISOString(),
    elapsedDays: Math.max(0, Math.floor(elapsedMs / 86_400_000)),
    amount: input.amount,
    refundedAmount: input.refundedAmount,
    remainingAmount: Math.max(0, input.amount - input.refundedAmount),
    consumedPoints: afterPayment.reduce((sum, row) => sum + Math.abs(row.change), 0),
    textConvertCount: afterPayment.filter((row) => row.reason === 'TEXT_CONVERT').length,
    downloadCount: afterPayment.filter((row) => row.reason === 'DOWNLOAD_FILE').length,
    otherUsageCount: afterPayment.filter((row) => row.reason !== 'TEXT_CONVERT' && row.reason !== 'DOWNLOAD_FILE').length,
    orderSyncBatches: input.orderSyncBatches,
    shipmentUploads: input.shipmentUploads,
    courierDownloads: input.courierDownloads,
    notCollected: [
      '텍스트 변환과 다운로드는 화면별로 구분 저장하지 않고 TEXT_CONVERT, DOWNLOAD_FILE로만 남습니다.',
      '사용량을 차감하지 않은 미리보기와 조회는 기록되지 않습니다.',
    ],
  };
}
