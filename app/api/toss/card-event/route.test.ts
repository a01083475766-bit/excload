import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { getServerSession, create } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  create: vi.fn(),
}));

vi.mock('next-auth', () => ({ getServerSession }));
vi.mock('@/app/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/app/lib/prisma', () => ({
  prisma: { paymentAttempt: { create } },
}));

import { POST } from '@/app/api/toss/card-event/route';

function request(body: unknown) {
  return new NextRequest('http://localhost/api/toss/card-event', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('card event route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    create.mockResolvedValue({ id: 'attempt-1' });
  });

  it('rejects a signed-out caller', async () => {
    getServerSession.mockResolvedValue(null);
    const response = await POST(request({ code: 'SUCCEEDED' }));
    expect(response.status).toBe(401);
    expect(create).not.toHaveBeenCalled();
  });

  it('records the session user and never accepts a browser success flag', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'user-1' } });
    const response = await POST(request({
      code: 'SUCCEEDED',
      status: 'SUCCEEDED',
      userId: 'someone-else',
      message: 'paid',
    }));
    expect(response.status).toBe(200);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].data.userId).toBe('user-1');
    expect(create.mock.calls[0][0].data.status).toBe('FAILED');
    expect(create.mock.calls[0][0].data.attemptType).toBe('CARD_REGISTER');
  });
});
