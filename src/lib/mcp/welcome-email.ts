/**
 * "Your portal account is ready" email with a one-time set-password link,
 * sent by the portal itself (existing SMTP_* settings). The link never goes
 * back to the MCP client: it is a credential, so only the account owner
 * receives it.
 */
import nodemailer from 'nodemailer';

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

export function welcomeEmail(input: { name?: string | null; link: string; loginUrl: string; isReset?: boolean }) {
  const first = (input.name || '').trim().split(/\s+/)[0];
  const greeting = first ? `Hi ${first},` : 'Hello,';
  const subject = input.isReset ? 'Set your SCAGO portal password' : 'Your SCAGO portal account is ready';
  const lead = input.isReset
    ? 'Here is a link to set a new password for your SCAGO portal account.'
    : 'An account has been created for you on the SCAGO portal. To start, choose your password with the button below.';
  const text = [
    greeting,
    '',
    lead,
    '',
    input.link,
    '',
    `After that, sign in at ${input.loginUrl} with this email address.`,
    'The link works once and expires after a while; if it has expired, use "Forgot password" on the sign-in page.',
    'If you were not expecting this email, you can ignore it.',
    '',
    'SCAGO IT',
    'Sickle Cell Awareness Group of Ontario (SCAGO)',
  ].join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#f5f5f4;font-family:Arial,Helvetica,sans-serif;color:#1c1917">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#C8262A;color:#fff;padding:20px 28px;font-size:18px;font-weight:bold">SCAGO Portal</td></tr>
<tr><td style="padding:28px;font-size:15px;line-height:1.6">
<p style="margin:0 0 16px">${escapeHtml(greeting)}</p>
<p style="margin:0 0 16px">${escapeHtml(lead)}</p>
<p style="margin:24px 0;text-align:center"><a href="${escapeHtml(input.link)}" style="display:inline-block;background:#C8262A;color:#fff;text-decoration:none;font-weight:bold;padding:12px 24px;border-radius:8px">Set my password</a></p>
<p style="margin:0 0 16px">After that, sign in at <a href="${escapeHtml(input.loginUrl)}" style="color:#C8262A">${escapeHtml(input.loginUrl)}</a> with this email address.</p>
<p style="margin:0 0 16px;font-size:13px;color:#57534e">The link works once and expires after a while. If it has expired, use "Forgot password" on the sign-in page. If you were not expecting this email, you can ignore it.</p>
<p style="margin:0">SCAGO IT<br>Sickle Cell Awareness Group of Ontario (SCAGO)</p>
</td></tr></table></td></tr></table></body></html>`;
  return { subject, text, html };
}

/** Generate a set-password link for the account and email it to its owner. */
export async function sendWelcomeEmail(
  auth: import('firebase-admin/auth').Auth,
  input: { email: string; name?: string | null; origin: string; isReset?: boolean },
): Promise<{ sent: boolean; error?: string }> {
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;
  if (!user || !pass) return { sent: false, error: 'Email is not set up on this site (SMTP_USER / SMTP_PASSWORD).' };
  try {
    const loginUrl = `${input.origin}/login`;
    const link = await auth.generatePasswordResetLink(input.email, { url: loginUrl, handleCodeInApp: false });
    const { subject, text, html } = welcomeEmail({ name: input.name, link, loginUrl, isReset: input.isReset });
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.ionos.com',
      port: Number(process.env.SMTP_PORT || 587),
      secure: false,
      auth: { user, pass },
    });
    await transporter.sendMail({ from: `"SCAGO Portal" <${user}>`, to: input.email, subject, text, html });
    return { sent: true };
  } catch (err) {
    console.error('[mcp] welcome email failed', err);
    return { sent: false, error: (err as Error)?.message?.slice(0, 200) || 'Email failed' };
  }
}
