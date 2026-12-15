export type StoredOrderRow = {
  rowId: string;
  revision: number;
  changeCursor: number;
  deletedAt: Date | null;
  expiresAt: Date;
  batchRequestId: string;
  rowCiphertext: string | null;
  rowIv: string | null;
  rowAuthTag: string | null;
  customCiphertext: string | null;
  customIv: string | null;
  customAuthTag: string | null;
  encryptionKeyVersion: number;
};

export type WorkspaceLock = {
  id: string;
  cursor: number;
  generation: number;
  retainedCursor: number;
};

export type OrderWorkspaceTx = {
  lockWorkspace(userId: string, kind: string): Promise<WorkspaceLock>;
  findRequest(userId: string, requestId: string): Promise<{ payloadHash: string; resultJson: string } | null>;
  saveRequest(input: {
    userId: string;
    workspaceId: string;
    requestId: string;
    payloadHash: string;
    resultJson: string;
  }): Promise<void>;
  countActive(workspaceId: string): Promise<number>;
  sumBytes(workspaceId: string): Promise<number>;
  findRows(workspaceId: string, rowIds: string[]): Promise<StoredOrderRow[]>;
  insertRow(input: StoredOrderRow & { userId: string; workspaceId: string }): Promise<void>;
  updateRow(
    workspaceId: string,
    rowId: string,
    expectedRevision: number,
    data: Omit<StoredOrderRow, 'rowId' | 'revision'> & { revision: number },
  ): Promise<boolean>;
  listChanges(workspaceId: string, since: number | null): Promise<StoredOrderRow[]>;
  readCursor(workspaceId: string): Promise<number>;
  bumpCursor(workspaceId: string): Promise<number>;
  findDispositions(rowIds: string[]): Promise<{ rowId: string }[]>;
  saveDisposition(input: {
    rowId: string;
    userId: string;
    workspaceId: string;
    reason: 'deleted' | 'exported';
    exportId?: string | null;
  }): Promise<void>;
  listDispositions(workspaceId: string): Promise<{ rowId: string }[]>;
  listRequestResults(workspaceId: string): Promise<string[]>;
  noteRetainedCursor(workspaceId: string, cursor: number): Promise<void>;
};

export type OrderWorkspacePurgeResult = {
  tombstoned: number;
  removed: number;
  exportsDeleted: number;
  requestsDeleted: number;
  /** true면 시간 예산으로 중단됨. 다음 cron/수동 재실행으로 이어서 정리한다. */
  incomplete: boolean;
};

export type OrderWorkspacePurgeOptions = {
  batchSize?: number;
  requestRetentionDays?: number;
  /** 이 시각(epoch ms)을 넘기면 배치 사이에서 중단한다. 없으면 한 실행에서 가능한 한 모두 처리. */
  deadlineMs?: number;
};

export type OrderWorkspaceStore = {
  transaction<T>(work: (tx: OrderWorkspaceTx) => Promise<T>): Promise<T>;
  purgeExpired(
    now: Date,
    tombstoneUntil: Date,
    options?: OrderWorkspacePurgeOptions,
  ): Promise<OrderWorkspacePurgeResult>;
};
