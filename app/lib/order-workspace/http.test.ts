import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  findUnique: vi.fn(),
}));

vi.mock('next-auth', () => ({
  getServerSession: mocks.getServerSession,
}));

vi.mock('@/app/lib/auth', () => ({
  authOptions: {},
}));

vi.mock('@/app/lib/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.findUnique },
  },
}));

import { requireOrderWorkspaceUserId } from '@/app/lib/order-workspace/http';

describe('requireOrderWorkspaceUserId audience', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.ORDER_WORKSPACE_SYNC_ENABLED;
    delete process.env.EXCLOAD_SYNC_AUDIENCE;
    delete process.env.EXCLOAD_SYNC_PILOT_USER_IDS;
  });

  it('마스터가 꺼져 있으면 세션을 보지 않는다', async () => {
    const result = await requireOrderWorkspaceUserId();
    expect('response' in result).toBe(true);
    if ('response' in result) expect(result.response.status).toBe(404);
    expect(mocks.getServerSession).not.toHaveBeenCalled();
  });

  it('허용 목록에 없으면 404이다', async () => {
    process.env.ORDER_WORKSPACE_SYNC_ENABLED = 'true';
    process.env.EXCLOAD_SYNC_AUDIENCE = 'pilot';
    process.env.EXCLOAD_SYNC_PILOT_USER_IDS = 'user-a';
    mocks.getServerSession.mockResolvedValue({ user: { email: 'b@localhost.invalid' } });
    mocks.findUnique.mockResolvedValue({ id: 'user-b', email: 'b@localhost.invalid' });
    const result = await requireOrderWorkspaceUserId();
    expect('response' in result).toBe(true);
    if ('response' in result) expect(result.response.status).toBe(404);
  });

  it('허용 계정은 userId를 돌려준다', async () => {
    process.env.ORDER_WORKSPACE_SYNC_ENABLED = 'true';
    process.env.EXCLOAD_SYNC_AUDIENCE = 'pilot';
    process.env.EXCLOAD_SYNC_PILOT_USER_IDS = 'user-a';
    mocks.getServerSession.mockResolvedValue({ user: { email: 'a@localhost.invalid' } });
    mocks.findUnique.mockResolvedValue({ id: 'user-a', email: 'a@localhost.invalid' });
    const result = await requireOrderWorkspaceUserId();
    expect(result).toEqual({ userId: 'user-a' });
  });
});
