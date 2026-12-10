import { Resend } from 'resend';
import { prisma } from '@/app/lib/prisma';
import { sanitizePaymentText } from '@/app/lib/toss/payment-guards';

const COOLDOWN_MS = 60 * 60 * 1000;

function recipient() {
  return (
    process.env.CONTACT_ADMIN_EMAIL?.trim() ||
    process.env.ADMIN_EMAIL?.trim() ||
    ''
  );
}

export async function notifyPaymentAlert(input: {
  alertKey: string;
  subject: string;
  lines: string[];
}) {
  try {
    if (process.env.VERCEL_ENV !== 'production' || process.env.TOSS_PAYMENTS_MODE !== 'live') {
      return { sent: false, reason: 'non_production' as const };
    }
    const key = input.alertKey.slice(0, 180);
    const now = new Date();
    const existing = await prisma.paymentAlertDispatch.findUnique({ where: { alertKey: key } });
    if (existing && now.getTime() - existing.lastSentAt.getTime() < COOLDOWN_MS) {
      await prisma.paymentAlertDispatch.update({
        where: { alertKey: key },
        data: { suppressedCount: { increment: 1 } },
      });
      return { sent: false, reason: 'rate_limited' as const };
    }

    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.PASSWORD_RESET_EMAIL_FROM || process.env.EMAIL_FROM || '';
    const to = recipient();
    if (!apiKey || !from || !to) {
      return { sent: false, reason: 'mail_config_missing' as const };
    }

    const text = input.lines.map((line) => sanitizePaymentText(line)).filter(Boolean).join('\n');
    const resend = new Resend(apiKey);
    await resend.emails.send({
      from,
      to,
      subject: `[엑클로드 결제] ${input.subject}`.slice(0, 120),
      text,
    });
    await prisma.paymentAlertDispatch.upsert({
      where: { alertKey: key },
      create: { alertKey: key, lastSentAt: now, suppressedCount: 0 },
      update: { lastSentAt: now },
    });
    return { sent: true as const };
  } catch (error) {
    console.error('[payment-alert] send skipped', error instanceof Error ? error.name : 'error');
    return { sent: false, reason: 'send_failed' as const };
  }
}
