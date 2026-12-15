import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/lib/auth';
import { prisma } from '@/app/lib/prisma';
import { syncCapabilityForUser } from '@/app/lib/sync-audience/capability';

/**
 * 현재 로그인 계정이 쓸 수 있는 동기화 기능만 알려 준다.
 * 허용 목록과 키는 내려주지 않는다.
 */
export async function GET() {
  const session = await getServerSession(authOptions);
  const email = session?.user?.email;
  if (!email) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  }
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true },
  });
  if (!user) {
    return NextResponse.json({ error: '사용자를 찾을 수 없습니다.' }, { status: 404 });
  }
  const capability = syncCapabilityForUser({ id: user.id, email: user.email });
  return NextResponse.json({
    userId: user.id,
    ...capability,
  });
}
