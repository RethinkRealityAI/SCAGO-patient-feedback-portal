/**
 * Server-only: generate a one-time password link with the Admin SDK and email
 * it from the portal's own SMTP account with the branded template. The link is
 * a credential, so it only ever goes to the account owner's inbox.
 */
import nodemailer from 'nodemailer';
import type { Auth } from 'firebase-admin/auth';
import { accountInviteEmail, passwordResetEmail, PORTAL_NAME, portalOrigin, toPortalActionLink } from './branded-email';

export type SendResult = { sent: boolean; error?: string; reason?: 'no-smtp' | 'no-user' | 'disabled' | 'failed' };

function transporter() {
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;
  if (!user || !pass) return null;
  return {
    user,
    t: nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.ionos.com',
      port: Number(process.env.SMTP_PORT || 587),
      secure: false,
      auth: { user, pass },
    }),
  };
}

async function brandedLink(auth: Auth, email: string, origin: string, continuePath?: string | null): Promise<string> {
  const raw = await auth.generatePasswordResetLink(email);
  // Fall back to Firebase's own link if the format ever changes: a working
  // unbranded link beats a broken branded one.
  return toPortalActionLink(raw, origin, { continuePath }) || raw;
}

export function smtpConfigured(): boolean {
  return Boolean(process.env.SMTP_USER && process.env.SMTP_PASSWORD);
}

/** "Forgot password?" from the sign-in page. Silent for unknown/disabled accounts. */
export async function sendPasswordResetEmail(auth: Auth, email: string): Promise<SendResult> {
  const smtp = transporter();
  if (!smtp) return { sent: false, reason: 'no-smtp', error: 'Email is not set up on this site.' };
  let user;
  try {
    user = await auth.getUserByEmail(email);
  } catch (err: any) {
    if (err?.code === 'auth/user-not-found') return { sent: false, reason: 'no-user' };
    throw err;
  }
  if (user.disabled) return { sent: false, reason: 'disabled' };
  const origin = portalOrigin();
  try {
    const link = await brandedLink(auth, email, origin);
    const { subject, text, html } = passwordResetEmail({ name: user.displayName, email, link, origin });
    await smtp.t.sendMail({ from: `"${PORTAL_NAME}" <${smtp.user}>`, to: email, subject, text, html });
    return { sent: true };
  } catch (err) {
    console.error('[password-reset] email failed', err);
    return { sent: false, reason: 'failed', error: (err as Error)?.message?.slice(0, 200) || 'Email failed' };
  }
}

/** Account invite / admin-sent "set your password" email. */
export async function sendAccountInviteEmail(
  auth: Auth,
  input: { email: string; name?: string | null; origin?: string; isReset?: boolean; continuePath?: string | null },
): Promise<SendResult> {
  const smtp = transporter();
  if (!smtp) return { sent: false, reason: 'no-smtp', error: 'Email is not set up on this site (SMTP_USER / SMTP_PASSWORD).' };
  const origin = (input.origin || portalOrigin()).replace(/\/+$/, '');
  try {
    const link = await brandedLink(auth, input.email, origin, input.continuePath);
    const { subject, text, html } = accountInviteEmail({ name: input.name, link, origin, isReset: input.isReset });
    await smtp.t.sendMail({ from: `"${PORTAL_NAME}" <${smtp.user}>`, to: input.email, subject, text, html });
    return { sent: true };
  } catch (err) {
    console.error('[account-email] failed', err);
    return { sent: false, reason: 'failed', error: (err as Error)?.message?.slice(0, 200) || 'Email failed' };
  }
}
