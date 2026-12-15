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

import { GET } from '@/app/api/user/sync-capability/route';

describe('GET /api/user/sync-capability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.EXCLOAD_SYNC_AUDIENCE;
    delete process.env.EXCLOAD_SYNC_PILOT_USER_IDS;
    delete process.env.WORKSPACE_SETTINGS_SYNC_ENABLED;
    delete process.env.ORDER_WORKSPACE_SYNC_ENABLED;
    delete process.env.ORDER_EXPORT_ENABLED;
  });

  it('비로그인은 401이다', async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const response = await GET();
    expect(response.status).toBe(401);
  });

  it('pilot 허용 계정만 기능이 열린다', async () => {
    process.env.EXCLOAD_SYNC_AUDIENCE = 'pilot';
    process.env.EXCLOAD_SYNC_PILOT_USER_IDS = 'user-a';
    process.env.WORKSPACE_SETTINGS_SYNC_ENABLED = 'true';
    process.env.ORDER_WORKSPACE_SYNC_ENABLED = 'true';
    process.env.ORDER_EXPORT_ENABLED = 'true';
    mocks.getServerSession.mockResolvedValue({ user: { email: 'a@localhost.invalid' } });
    mocks.findUnique.mockResolvedValue({ id: 'user-a', email: 'a@localhost.invalid' });
    const allowed = await (await GET()).json();
    expect(allowed).toMatchObject({
      userId: 'user-a',
      workspaceSettings: true,
      orderWorkspace: true,
      orderExport: true,
    });

    mocks.findUnique.mockResolvedValue({ id: 'user-b', email: 'b@localhost.invalid' });
    const blocked = await (await GET()).json();
    expect(blocked).toMatchObject({
      userId: 'user-b',
      workspaceSettings: false,
      orderWorkspace: false,
      orderExport: false,
    });
  });
});
