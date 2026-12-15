import { NextResponse } from 'next/server';
import { prismaWorkspaceSettingsDb } from '@/app/lib/workspace-settings/prisma-db';
import {
  deleteWorkspaceSetting,
  putWorkspaceSetting,
} from '@/app/lib/workspace-settings/service';
import { requireWorkspaceSettingsUserId } from '@/app/lib/workspace-settings/http';

function readMutation(body: unknown): { revision: number; requestId: string; payload?: unknown } | null {
  if (!body || typeof body !== 'object') return null;
  const revision = (body as { revision?: unknown }).revision;
  const requestId = (body as { requestId?: unknown }).requestId;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) return null;
  if (typeof requestId !== 'string' || !requestId.trim()) return null;
  return {
    revision,
    requestId: requestId.trim(),
    payload: (body as { payload?: unknown }).payload,
  };
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ key: string }> },
) {
  const auth = await requireWorkspaceSettingsUserId();
  if ('response' in auth) return auth.response;
  const { key } = await context.params;
  const parsed = readMutation(await request.json().catch(() => null));
  if (!parsed || parsed.payload === undefined) {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }

  try {
    const result = await putWorkspaceSetting(prismaWorkspaceSettingsDb(), auth.userId, key, {
      revision: parsed.revision,
      requestId: parsed.requestId,
      payload: parsed.payload,
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, revision: result.revision },
        { status: result.status },
      );
    }
    return NextResponse.json({ setting: result.setting, replayed: result.replayed ?? false, unchanged: result.unchanged ?? false });
  } catch (error) {
    console.error('[workspace-settings] put failed', { key, name: error instanceof Error ? error.name : 'error' });
    return NextResponse.json({ error: '설정을 저장하지 못했습니다.' }, { status: 500 });
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ key: string }> },
) {
  const auth = await requireWorkspaceSettingsUserId();
  if ('response' in auth) return auth.response;
  const { key } = await context.params;
  const parsed = readMutation(await request.json().catch(() => null));
  if (!parsed) {
    return NextResponse.json({ error: '요청 형식이 올바르지 않습니다.' }, { status: 400 });
  }

  try {
    const result = await deleteWorkspaceSetting(prismaWorkspaceSettingsDb(), auth.userId, key, {
      revision: parsed.revision,
      requestId: parsed.requestId,
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, revision: result.revision },
        { status: result.status },
      );
    }
    return NextResponse.json({ setting: result.setting, replayed: result.replayed ?? false });
  } catch (error) {
    console.error('[workspace-settings] delete failed', { key, name: error instanceof Error ? error.name : 'error' });
    return NextResponse.json({ error: '설정을 삭제하지 못했습니다.' }, { status: 500 });
  }
}
