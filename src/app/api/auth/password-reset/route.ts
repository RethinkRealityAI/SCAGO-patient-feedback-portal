import { NextResponse } from 'next/server';
import { checkRateLimit, getRateLimitKey } from '@/lib/rate-limiter';

export const runtime = 'nodejs';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * POST { email } -> sends the branded "Reset your SCAGO Portal password"
 * email from the portal's SMTP account.
 *
 * Always answers { ok: true } for a well-formed email, whether or not an
 * account exists, so the form can't be used to find out who has an account.
 * Answers { ok: false, fallback: true } only when email isn't set up on the
 * site, so the browser can fall back to Firebase's own (unbranded) email.
 */
export async function POST(request: Request) {
  let email = '';
  try {
    const body = await request.json();
    email = String(body?.email || '').trim().toLowerCase();
  } catch {
    /* handled below */
  }
  if (!EMAIL_RE.test(email) || email.length > 254) {
    return NextResponse.json({ ok: false, error: 'Please enter a valid email address.' }, { status: 400 });
  }

  const ip = checkRateLimit(`pwreset:${getRateLimitKey(request)}`, { maxRequests: 10, windowMs: 15 * 60 * 1000 });
  const perEmail = checkRateLimit(`pwreset-email:${email}`, { maxRequests: 3, windowMs: 15 * 60 * 1000 });
  if (!ip.allowed || !perEmail.allowed) {
    return NextResponse.json(
      { ok: false, error: 'Too many reset requests. Please wait a few minutes and try again.' },
      { status: 429 },
    );
  }

  try {
    const { getAdminAuth } = await import('@/lib/firebase-admin');
    const { sendPasswordResetEmail } = await import('@/lib/auth/send-account-email');
    const res = await sendPasswordResetEmail(getAdminAuth(), email);
    if (res.reason === 'no-smtp') return NextResponse.json({ ok: false, fallback: true });
    if (res.reason === 'failed') {
      return NextResponse.json(
        { ok: false, fallback: true, error: 'We could not send the email just now.' },
        { status: 502 },
      );
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[password-reset] error', err);
    return NextResponse.json({ ok: false, fallback: true }, { status: 500 });
  }
}
