import { randomUUID } from 'crypto';
import { BASE_HEADERS_ARRAY } from '@/app/pipeline/order/order-pipeline';
import { runMergePipeline } from '@/app/pipeline/merge/merge-pipeline';
import type { TemplateBridgeFile } from '@/app/pipeline/template/types';
import {
  buildPreviewDownloadAoA,
  createPreviewDownloadWorkbook,
} from '@/app/lib/excel/preview-download-xlsx';
import { canonicalJson } from '@/app/lib/workspace-settings/canonical';
import {
  decryptOrderPayload,
  encryptOrderPayload,
  orderPayloadMac,
  orderRowAad,
} from '@/app/lib/order-workspace/crypto';
import { orderExportRetentionDays } from '@/app/lib/order-workspace/limits';
import {
  assertCourierKind,
  assertRequestId,
  assertRowId,
  assertStandardRow,
  OrderWorkspaceInputError,
} from '@/app/lib/order-workspace/policy';
import {
  OrderWorkspaceConflictError,
  OrderWorkspaceKeyError,
} from '@/app/lib/order-workspace/service';
import type { StoredOrderRow } from '@/app/lib/order-workspace/store';
import { isOrderWorkspaceEncryptionConfigured } from '@/app/lib/order-workspace/crypto';

export class OrderExportPaymentError extends Error {
  constructor() {
    super('사용량이 부족합니다.');
    this.name = 'OrderExportPaymentError';
  }
}

export type ExportSnapshot = {
  headers: string[];
  rows: string[][];
};

export type CourierExportInput = {
  requestId: string;
  fileName: string;
  templateLabel: string;
  courierHeaders: string[];
  mappedBaseHeaders: (string | null)[];
  fixedInput: Record<string, string>;
  rows: { rowId: string; expectedRevision: number }[];
  outputOverrides: Record<string, Record<string, string>>;
};

export type CourierExportResult = {
  exportId: string;
  replayed: boolean;
  fileName: string;
  templateLabel: string;
  orderCount: number;
  pointsCharged: number;
  pointsRemaining: number | null;
  completedRowIds: string[];
  snapshot: ExportSnapshot;
  cursor: number;
};

export type ExportTx = {
  lockWorkspace(userId: string): Promise<{ id: string; cursor: number }>;
  findRequest(userId: string, requestId: string): Promise<{ payloadHash: string; resultJson: string } | null>;
  findExport(userId: string, exportId: string): Promise<{
    fileName: string;
    templateLabel: string;
    workspaceId: string;
    snapshotCiphertext: string;
    snapshotIv: string;
    snapshotAuthTag: string;
    pointsCharged: number;
  } | null>;
  findRows(workspaceId: string, rowIds: string[]): Promise<StoredOrderRow[]>;
  findDispositions(rowIds: string[]): Promise<{ rowId: string }[]>;
  bumpCursor(workspaceId: string): Promise<number>;
  completeRow(workspaceId: string, rowId: string, expectedRevision: number, cursor: number, now: Date): Promise<boolean>;
  saveDisposition(input: {
    rowId: string;
    userId: string;
    workspaceId: string;
    exportId: string;
  }): Promise<void>;
  saveRequest(input: {
    userId: string;
    workspaceId: string;
    requestId: string;
    payloadHash: string;
    resultJson: string;
  }): Promise<void>;
  saveExport(input: {
    id: string;
    userId: string;
    workspaceId: string;
    requestId: string;
    payloadHash: string;
    fileName: string;
    templateLabel: string;
    orderCount: number;
    pointsCharged: number;
    pointHistoryId: string | null;
    snapshotCiphertext: string;
    snapshotIv: string;
    snapshotAuthTag: string;
    encryptionKeyVersion: number;
    expiresAt: Date;
    items: { rowId: string; revision: number }[];
  }): Promise<void>;
  charge(userId: string): Promise<{ charged: number; pointHistoryId: string | null; points: number }>;
};

export type ExportDatabase = {
  transaction<T>(work: (tx: ExportTx) => Promise<T>): Promise<T>;
};

const DOWNLOAD_COST = 1000;

export function exportMacBody(input: CourierExportInput): unknown {
  return {
    fileName: input.fileName,
    templateLabel: input.templateLabel,
    courierHeaders: input.courierHeaders,
    mappedBaseHeaders: input.mappedBaseHeaders,
    fixedInput: input.fixedInput,
    rows: [...input.rows].sort((a, b) => a.rowId.localeCompare(b.rowId)),
    outputOverrides: input.outputOverrides,
  };
}

export function assertCourierExportInput(input: CourierExportInput): void {
  assertCourierKind('courier');
  assertRequestId(input.requestId);
  if (!input.fileName || input.fileName.length > 120 || /[\\/]/.test(input.fileName)) {
    throw new OrderWorkspaceInputError('파일명이 올바르지 않습니다.');
  }
  if (!input.templateLabel || input.templateLabel.length > 80) {
    throw new OrderWorkspaceInputError('양식 이름이 올바르지 않습니다.');
  }
  if (
    input.courierHeaders.length === 0 ||
    input.courierHeaders.length > 80 ||
    input.courierHeaders.length !== input.mappedBaseHeaders.length ||
    input.rows.length === 0 ||
    input.rows.length > 2500
  ) {
    throw new OrderWorkspaceInputError('다운로드 대상이 올바르지 않습니다.');
  }
  const seen = new Set<string>();
  for (const row of input.rows) {
    assertRowId(row.rowId);
    if (seen.has(row.rowId) || !Number.isInteger(row.expectedRevision) || row.expectedRevision < 1) {
      throw new OrderWorkspaceInputError('다운로드 대상 주문이 올바르지 않습니다.');
    }
    seen.add(row.rowId);
  }
}

function templateFromInput(input: CourierExportInput): TemplateBridgeFile {
  return {
    baseHeaders: [...BASE_HEADERS_ARRAY],
    courierHeaders: input.courierHeaders,
    mappedBaseHeaders: input.mappedBaseHeaders,
    unknownHeaders: [],
  };
}

function decryptStandard(userId: string, workspaceId: string, row: StoredOrderRow): Record<string, string> {
  if (!row.rowCiphertext || !row.rowIv || !row.rowAuthTag) {
    throw new OrderWorkspaceKeyError();
  }
  const parsed = JSON.parse(
    decryptOrderPayload(
      { ciphertext: row.rowCiphertext, iv: row.rowIv, authTag: row.rowAuthTag },
      orderRowAad(userId, workspaceId, row.rowId, 'row'),
    ),
  ) as Record<string, string>;
  return assertStandardRow(parsed);
}

async function buildSnapshot(
  userId: string,
  workspaceId: string,
  input: CourierExportInput,
  stored: Map<string, StoredOrderRow>,
): Promise<ExportSnapshot> {
  const ordered = input.rows.map((row) => {
    const current = stored.get(row.rowId);
    if (!current || current.deletedAt || current.revision !== row.expectedRevision) {
      throw new OrderWorkspaceConflictError();
    }
    return { rowId: row.rowId, standardRow: decryptStandard(userId, workspaceId, current) };
  });
  const merged = await runMergePipeline({
    template: templateFromInput(input),
    orderData: {
      baseHeaders: BASE_HEADERS_ARRAY,
      rows: ordered.map((row) => row.standardRow),
      unknownHeaders: [],
    },
    fixedInput: input.fixedInput,
  });
  if (
    !merged.sourceRowIndexes ||
    merged.sourceRowIndexes.length !== ordered.length ||
    merged.previewRows.length !== ordered.length ||
    merged.sourceRowIndexes.some((index, position) => index !== position)
  ) {
    throw new OrderWorkspaceConflictError();
  }
  const previewRows = merged.previewRows.map((row, index) => {
    const data = { ...row };
    const overrides = input.outputOverrides[ordered[index]!.rowId] ?? {};
    for (const [header, value] of Object.entries(overrides)) {
      if (input.courierHeaders.includes(header) && typeof value === 'string' && value.length <= 500) {
        data[header] = value;
      }
    }
    return { rowId: ordered[index]!.rowId, data };
  });
  const aoa = buildPreviewDownloadAoA(input.courierHeaders, previewRows, {});
  createPreviewDownloadWorkbook(aoa);
  return { headers: aoa[0] ?? [], rows: aoa.slice(1) };
}

function readSnapshot(
  userId: string,
  workspaceId: string,
  exportId: string,
  packed: { snapshotCiphertext: string; snapshotIv: string; snapshotAuthTag: string },
): ExportSnapshot {
  const parsed = JSON.parse(
    decryptOrderPayload(
      {
        ciphertext: packed.snapshotCiphertext,
        iv: packed.snapshotIv,
        authTag: packed.snapshotAuthTag,
      },
      orderRowAad(userId, workspaceId, exportId, 'export'),
    ),
  ) as ExportSnapshot;
  if (!Array.isArray(parsed.headers) || !Array.isArray(parsed.rows)) {
    throw new OrderWorkspaceKeyError();
  }
  return parsed;
}

export async function commitCourierExport(
  db: ExportDatabase,
  userId: string,
  input: CourierExportInput,
  now = new Date(),
): Promise<CourierExportResult> {
  if (!isOrderWorkspaceEncryptionConfigured()) throw new OrderWorkspaceKeyError();
  assertCourierExportInput(input);
  const mac = orderPayloadMac(canonicalJson(exportMacBody(input)));
  return db.transaction(async (tx) => {
    const existing = await tx.findRequest(userId, input.requestId);
    if (existing) {
      if (existing.payloadHash !== mac) throw new OrderWorkspaceConflictError();
      const stored = JSON.parse(existing.resultJson) as { exportId: string; cursor: number; pointsCharged: number };
      const found = await tx.findExport(userId, stored.exportId);
      if (!found) throw new OrderWorkspaceConflictError();
      return {
        exportId: stored.exportId,
        replayed: true,
        fileName: found.fileName,
        templateLabel: found.templateLabel,
        orderCount: input.rows.length,
        pointsCharged: stored.pointsCharged,
        pointsRemaining: null,
        completedRowIds: input.rows.map((row) => row.rowId),
        snapshot: readSnapshot(userId, found.workspaceId, stored.exportId, found),
        cursor: stored.cursor,
      };
    }
    const workspace = await tx.lockWorkspace(userId);
    const disposed = await tx.findDispositions(input.rows.map((row) => row.rowId));
    if (disposed.length > 0) throw new OrderWorkspaceConflictError();
    const foundRows = await tx.findRows(workspace.id, input.rows.map((row) => row.rowId));
    const byId = new Map(foundRows.map((row) => [row.rowId, row]));
    const snapshot = await buildSnapshot(userId, workspace.id, input, byId);
    const charge = await tx.charge(userId);
    const exportId = randomUUID();
    const encrypted = encryptOrderPayload(
      canonicalJson(snapshot),
      orderRowAad(userId, workspace.id, exportId, 'export'),
    );
    const cursor = await tx.bumpCursor(workspace.id);
    await tx.saveExport({
      id: exportId,
      userId,
      workspaceId: workspace.id,
      requestId: input.requestId,
      payloadHash: mac,
      fileName: input.fileName,
      templateLabel: input.templateLabel,
      orderCount: input.rows.length,
      pointsCharged: charge.charged,
      pointHistoryId: charge.pointHistoryId,
      snapshotCiphertext: encrypted.ciphertext,
      snapshotIv: encrypted.iv,
      snapshotAuthTag: encrypted.authTag,
      encryptionKeyVersion: encrypted.keyVersion,
      expiresAt: new Date(now.getTime() + orderExportRetentionDays() * 24 * 60 * 60 * 1000),
      items: input.rows.map((row) => ({ rowId: row.rowId, revision: row.expectedRevision })),
    });
    for (const row of input.rows) {
      const completed = await tx.completeRow(workspace.id, row.rowId, row.expectedRevision, cursor, now);
      if (!completed) throw new OrderWorkspaceConflictError();
      await tx.saveDisposition({
        rowId: row.rowId,
        userId,
        workspaceId: workspace.id,
        exportId,
      });
    }
    const resultJson = JSON.stringify({
      exportId,
      cursor,
      pointsCharged: charge.charged,
    });
    await tx.saveRequest({
      userId,
      workspaceId: workspace.id,
      requestId: input.requestId,
      payloadHash: mac,
      resultJson,
    });
    return {
      exportId,
      replayed: false,
      fileName: input.fileName,
      templateLabel: input.templateLabel,
      orderCount: input.rows.length,
      pointsCharged: charge.charged,
      pointsRemaining: charge.points,
      completedRowIds: input.rows.map((row) => row.rowId),
      snapshot,
      cursor,
    };
  });
}

export const SHARED_DOWNLOAD_POINT_COST = DOWNLOAD_COST;
