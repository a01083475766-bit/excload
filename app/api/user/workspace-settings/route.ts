import { NextResponse } from 'next/server';
import { prismaWorkspaceSettingsDb } from '@/app/lib/workspace-settings/prisma-db';
import { listWorkspaceSettings } from '@/app/lib/workspace-settings/service';
import { requireWorkspaceSettingsUserId } from '@/app/lib/workspace-settings/http';

export async function GET() {
  const auth = await requireWorkspaceSettingsUserId();
  if ('response' in auth) return auth.response;

  try {
    const settings = await listWorkspaceSettings(prismaWorkspaceSettingsDb(), auth.userId);
    return NextResponse.json({ settings });
  } catch (error) {
    console.error('[workspace-settings] list failed', error instanceof Error ? error.name : 'error');
    return NextResponse.json({ error: '설정을 불러오지 못했습니다.' }, { status: 500 });
  }
}
