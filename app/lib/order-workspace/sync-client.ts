import type { OrderMutationInput, OrderCustomCell } from '@/app/lib/order-workspace/policy';

export type RemoteOrderRow = {
  rowId: string;
  revision: number;
  deleted: boolean;
  standardRow: Record<string, string> | null;
  customColumns: OrderCustomCell[];
};

export type RemoteOrderList = {
  cursor: number;
  generation?: number;
  retainedCursor?: number;
  mode?: 'full' | 'refresh' | 'changes';
  rows: RemoteOrderRow[];
  undecryptable: number;
  decryptStatus?: 'empty' | 'ok' | 'partial' | 'failed';
  acknowledgedRowIds?: string[];
};

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function fetchOrderWorkspace(cursor: number | null): Promise<
  | { ok: true; body: RemoteOrderList }
  | { ok: false; status: number }
> {
  const params = new URLSearchParams({ kind: 'courier' });
  if (cursor != null) params.set('cursor', String(cursor));
  const response = await fetch(`/api/user/order-workspace?${params.toString()}`, {
    method: 'GET',
    cache: 'no-store',
  });
  if (!response.ok) return { ok: false, status: response.status };
  const body = (await readJson(response)) as RemoteOrderList | null;
  if (!body || !Array.isArray(body.rows) || typeof body.cursor !== 'number') {
    return { ok: false, status: 500 };
  }
  return { ok: true, body };
}

export async function postOrderMutation(
  input: OrderMutationInput,
): Promise<{ ok: true; cursor: number; rows: { rowId: string; revision: number; deleted: boolean }[] } | { ok: false; status: number; error?: string }> {
  const response = await fetch('/api/user/order-workspace/mutations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const failed = (await readJson(response)) as { error?: string } | null;
    return { ok: false, status: response.status, error: failed?.error };
  }
  const body = (await readJson(response)) as {
    cursor?: number;
    rows?: { rowId: string; revision: number; deleted: boolean }[];
  } | null;
  if (!body || typeof body.cursor !== 'number' || !Array.isArray(body.rows)) {
    return { ok: false, status: 500 };
  }
  return { ok: true, cursor: body.cursor, rows: body.rows };
}
