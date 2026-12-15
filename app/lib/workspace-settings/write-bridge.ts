type WorkspaceSettingWriteListener = (
  baseKey: string,
  userId: string | null,
  op: 'set' | 'delete',
) => void;

let listener: WorkspaceSettingWriteListener | null = null;
let suppressDepth = 0;

export function setWorkspaceSettingWriteListener(next: WorkspaceSettingWriteListener | null): void {
  listener = next;
}

export function runWithoutWorkspaceSettingWrite(fn: () => void): void {
  suppressDepth += 1;
  try {
    fn();
  } finally {
    suppressDepth -= 1;
  }
}

export function notifyWorkspaceSettingWrite(
  baseKey: string,
  userId: string | null,
  op: 'set' | 'delete',
): void {
  if (suppressDepth > 0) return;
  listener?.(baseKey, userId, op);
}
