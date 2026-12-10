import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notifyPaymentAlert } from '@/app/lib/toss/alerts';

const { findUnique, update, upsert, send } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
  upsert: vi.fn(),
  send: vi.fn(),
}));

vi.mock('@/app/lib/prisma', () => ({
  prisma: {
    paymentAlertDispatch: { findUnique, update, upsert },
  },
}));

vi.mock('resend', () => ({
  Resend: class {
    emails = { send };
  },
}));

describe('notifyPaymentAlert', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('TOSS_PAYMENTS_MODE', 'live');
    vi.stubEnv('RESEND_API_KEY', 're_test');
    vi.stubEnv('PASSWORD_RESET_EMAIL_FROM', 'billing@example.com');
    vi.stubEnv('CONTACT_ADMIN_EMAIL', 'admin@example.com');
    send.mockResolvedValue({ id: 'mail' });
    upsert.mockResolvedValue({});
    update.mockResolvedValue({});
  });

  it('sends one alert and suppresses the same key inside the cooldown', async () => {
    findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
      alertKey: 'system:API_KEY_ACCESS_DENIED',
      lastSentAt: new Date(),
      suppressedCount: 0,
    });

    const first = await notifyPaymentAlert({
      alertKey: 'system:API_KEY_ACCESS_DENIED',
      subject: '토스 API IP 차단',
      lines: ['live_sk_abcdefghijklmnopqrstuv'],
    });
    const second = await notifyPaymentAlert({
      alertKey: 'system:API_KEY_ACCESS_DENIED',
      subject: '토스 API IP 차단',
      lines: ['다시'],
    });

    expect(first).toEqual({ sent: true });
    expect(second).toEqual({ sent: false, reason: 'rate_limited' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].text).not.toContain('live_sk_');
  });

  it('does not throw when mail delivery fails', async () => {
    findUnique.mockResolvedValue(null);
    send.mockRejectedValue(new Error('smtp down'));
    await expect(
      notifyPaymentAlert({ alertKey: 'system:PROXY_UNAVAILABLE', subject: '프록시', lines: ['연결 실패'] })
    ).resolves.toEqual({ sent: false, reason: 'send_failed' });
  });
});
