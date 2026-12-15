import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import { prisma } from '@/app/lib/prisma';
import { isWorkspaceSettingsSyncServerEnabled } from '@/app/lib/workspace-settings/flags';
import { isUserInSyncAudience } from '@/app/lib/sync-audience/audience';

export function workspaceSettingsDisabled() {
  return NextResponse.json({ error: 'disabled' }, { status: 404 });
}

export async function requireWorkspaceSettingsUserId(): Promise<
  { userId: string } | { response: NextResponse }
> {
  if (!isWorkspaceSettingsSyncServerEnabled()) return { response: workspaceSettingsDisabled() };
  const session = await getServerSession(authOptions);
  const email = session?.user?.email;
  if (!email) {
    return { response: NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 }) };
  }
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true },
  });
  if (!user) {
    return { response: NextResponse.json({ error: '사용자를 찾을 수 없습니다.' }, { status: 404 }) };
  }
  if (!isUserInSyncAudience({ id: user.id, email: user.email })) {
    return { response: workspaceSettingsDisabled() };
  }
  return { userId: user.id };
}
