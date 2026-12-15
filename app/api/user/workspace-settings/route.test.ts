import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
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
    userWorkspaceSetting: { findMany: mocks.findMany },
  },
}));

import { GET } from '@/app/api/user/workspace-settings/route';

describe('GET /api/user/workspace-settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.WORKSPACE_SETTINGS_SYNC_ENABLED;
    delete process.env.EXCLOAD_SYNC_AUDIENCE;
    delete process.env.EXCLOAD_SYNC_PILOT_USER_IDS;
  });

  it('스위치가 꺼져 있으면 데이터베이스를 읽지 않는다', async () => {
    const response = await GET();
    expect(response.status).toBe(404);
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it('pilot이 아닌 계정은 설정을 조회하지 못한다', async () => {
    process.env.WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    process.env.EXCLOAD_SYNC_AUDIENCE = 'pilot';
    process.env.EXCLOAD_SYNC_PILOT_USER_IDS = 'user-a';
    process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY = Buffer.alloc(32, 1).toString('base64');
    mocks.getServerSession.mockResolvedValue({ user: { email: 'b@example.com' } });
    mocks.findUnique.mockResolvedValue({ id: 'user-b', email: 'b@example.com' });

    const response = await GET();
    expect(response.status).toBe(404);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it('다른 계정 세션의 사용자만 조회한다', async () => {
    process.env.WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    process.env.EXCLOAD_SYNC_AUDIENCE = 'all';
    process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY = Buffer.alloc(32, 1).toString('base64');
    mocks.getServerSession.mockResolvedValue({ user: { email: 'a@example.com' } });
    mocks.findUnique.mockResolvedValue({ id: 'user-a', email: 'a@example.com' });
    mocks.findMany.mockResolvedValue([]);

    const response = await GET();
    expect(response.status).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith({ where: { userId: 'user-a' } });
  });
});
