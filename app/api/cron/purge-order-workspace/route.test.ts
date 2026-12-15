import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  purgeExpiredOrderRows: vi.fn(),
}));

vi.mock('@/app/lib/order-workspace/service', () => ({
  purgeExpiredOrderRows: mocks.purgeExpiredOrderRows,
}));

vi.mock('@/app/lib/order-workspace/prisma-db', () => ({
  prismaOrderWorkspaceStore: () => ({}),
}));

import { GET } from '@/app/api/cron/purge-order-workspace/route';

function request(auth?: string) {
  return new NextRequest('http://127.0.0.1/api/cron/purge-order-workspace', {
    headers: auth ? { authorization: auth } : undefined,
  });
}

describe('GET /api/cron/purge-order-workspace', () => {
  const previous = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = 'phase14-cron-secret';
  });

  afterEach(() => {
    if (previous == null) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  });

  it('비밀이 없거나 인증이 틀리면 실행하지 않는다', async () => {
    delete process.env.CRON_SECRET;
    expect((await GET(request('Bearer phase14-cron-secret'))).status).toBe(401);
    process.env.CRON_SECRET = 'phase14-cron-secret';
    expect((await GET(request())).status).toBe(401);
    expect((await GET(request('Bearer wrong'))).status).toBe(401);
    expect(mocks.purgeExpiredOrderRows).not.toHaveBeenCalled();
  });

  it('유효한 Bearer면 건수만 돌려준다', async () => {
    mocks.purgeExpiredOrderRows.mockResolvedValue({
      tombstoned: 2,
      removed: 1,
      exportsDeleted: 3,
      requestsDeleted: 4,
      incomplete: true,
    });
    const response = await GET(request('Bearer phase14-cron-secret'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      tombstoned: 2,
      removed: 1,
      exportsDeleted: 3,
      requestsDeleted: 4,
      incomplete: true,
    });
  });
});
