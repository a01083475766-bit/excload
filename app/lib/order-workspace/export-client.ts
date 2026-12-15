import type { CourierExportInput, CourierExportResult, ExportSnapshot } from '@/app/lib/order-workspace/export-service';

export type SharedExportResponse = CourierExportResult;

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function postCourierExport(
  input: CourierExportInput,
): Promise<{ ok: true; body: SharedExportResponse } | { ok: false; status: number; error?: string }> {
  let response: Response;
  try {
    response = await fetch('/api/user/order-workspace/exports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  } catch {
    return { ok: false, status: 0 };
  }
  const body = await readJson(response);
  if (!response.ok) {
    const failed = body as { error?: string } | null;
    return { ok: false, status: response.status, error: failed?.error };
  }
  const parsed = body as SharedExportResponse | null;
  if (!parsed?.exportId || !parsed.snapshot) return { ok: false, status: 500 };
  return { ok: true, body: parsed };
}

export async function fetchCourierExportFile(exportId: string): Promise<
  | {
      ok: true;
      fileName: string;
      templateLabel: string;
      snapshot: ExportSnapshot;
      createdAt: string;
      expiresAt: string;
      orderCount: number;
    }
  | { ok: false; status: number }
> {
  const response = await fetch(`/api/user/order-workspace/exports/${encodeURIComponent(exportId)}`, {
    cache: 'no-store',
  });
  if (!response.ok) return { ok: false, status: response.status };
  const body = (await readJson(response)) as {
    fileName?: string;
    templateLabel?: string;
    headers?: string[];
    rows?: string[][];
    createdAt?: string;
    expiresAt?: string;
    orderCount?: number;
  } | null;
  if (!body?.fileName || !Array.isArray(body.headers) || !Array.isArray(body.rows)) {
    return { ok: false, status: 500 };
  }
  return {
    ok: true,
    fileName: body.fileName,
    templateLabel: body.templateLabel ?? '',
    snapshot: { headers: body.headers, rows: body.rows },
    createdAt: body.createdAt ?? '',
    expiresAt: body.expiresAt ?? '',
    orderCount: body.orderCount ?? body.rows.length,
  };
}

export async function fetchCourierExportList(): Promise<
  | {
      ok: true;
      exports: {
        id: string;
        fileName: string;
        templateLabel: string;
        orderCount: number;
        createdAt: string;
        expiresAt: string;
      }[];
    }
  | { ok: false; status: number }
> {
  const response = await fetch('/api/user/order-workspace/exports', { cache: 'no-store' });
  if (!response.ok) return { ok: false, status: response.status };
  const body = (await readJson(response)) as { exports?: unknown } | null;
  if (!body || !Array.isArray(body.exports)) return { ok: false, status: 500 };
  return { ok: true, exports: body.exports as {
    id: string;
    fileName: string;
    templateLabel: string;
    orderCount: number;
    createdAt: string;
    expiresAt: string;
  }[] };
}
