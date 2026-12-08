/**
 * Branded account emails (password reset, account invite) and the link
 * helpers they share. Pure functions: no Firebase, no SMTP, so they can be
 * unit-tested and previewed.
 *
 * Every account email sends people to the portal's own /auth/action page
 * instead of Firebase's default "project-6988..." page, so the whole flow
 * carries the SCAGO Portal name and branding.
 */

export const PORTAL_NAME = 'SCAGO Portal';
export const ORG_NAME = 'Sickle Cell Awareness Group of Ontario';
export const SUPPORT_EMAIL = 'tech@sicklecellanemia.ca';
const BRAND_RED = '#C8262A';

/** The portal's public origin for links in emails (never taken from the request Host header). */
export function portalOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL || process.env.URL || 'https://scago-portal.netlify.app';
  return raw.replace(/\/+$/, '');
}

/**
 * Only same-site paths may be used as the page to land on after sign-in
 * (no open redirects through a password email).
 */
export function safeContinuePath(path: string | null | undefined): string | null {
  if (!path) return null;
  const p = path.trim();
  if (!p.startsWith('/') || p.startsWith('//') || p.includes('\\') || p.includes('..')) return null;
  if (p === '/login' || p.startsWith('/login?') || p.startsWith('/auth/')) return null;
  return p;
}

/**
 * Turn a link from the Admin SDK (generatePasswordResetLink) into a link to
 * the portal's branded action page. Returns null if the link has no oobCode.
 */
export function toPortalActionLink(
  firebaseLink: string,
  origin: string,
  opts: { continuePath?: string | null } = {},
): string | null {
  let code: string | null = null;
  let mode = 'resetPassword';
  try {
    const u = new URL(firebaseLink);
    code = u.searchParams.get('oobCode');
    mode = u.searchParams.get('mode') || mode;
  } catch {
    return null;
  }
  if (!code) return null;
  const out = new URL('/auth/action', origin);
  out.searchParams.set('mode', mode);
  out.searchParams.set('oobCode', code);
  const cont = safeContinuePath(opts.continuePath);
  if (cont) out.searchParams.set('continue', cont);
  return out.toString();
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function firstName(name?: string | null): string {
  return (name || '').trim().split(/\s+/)[0] || '';
}

type EmailParts = {
  origin: string;
  preheader: string;
  heading: string;
  greeting: string;
  paragraphs: string[];
  buttonLabel: string;
  link: string;
  note: string;
};

/** One shared HTML layout so every portal account email looks the same. */
function layout(p: EmailParts): string {
  const logo = `${p.origin}/brand/scago-logo.png`;
  const paras = p.paragraphs
    .map((t) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#292524">${escapeHtml(t)}</p>`)
    .join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><title>${escapeHtml(p.heading)}</title></head>
<body style="margin:0;padding:0;background:#f5f5f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,Helvetica,sans-serif;color:#1c1917">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(p.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f4"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td align="center" style="padding:0 0 20px">
<img src="${escapeHtml(logo)}" width="180" alt="SCAGO - ${escapeHtml(ORG_NAME)}" style="display:block;width:180px;max-width:60%;height:auto;border:0">
</td></tr>
<tr><td style="background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.06)">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td style="height:6px;background:${BRAND_RED};font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="padding:32px 32px 8px">
<p style="margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;font-weight:700;color:${BRAND_RED}">${PORTAL_NAME}</p>
<h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;color:#1c1917">${escapeHtml(p.heading)}</h1>
<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#292524">${escapeHtml(p.greeting)}</p>
${paras}
</td></tr>
<tr><td align="center" style="padding:8px 32px 24px">
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:10px;background:${BRAND_RED}">
<a href="${escapeHtml(p.link)}" style="display:inline-block;padding:14px 32px;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px">${escapeHtml(p.buttonLabel)}</a>
</td></tr></table>
</td></tr>
<tr><td style="padding:0 32px 28px">
<div style="background:#fafaf9;border:1px solid #e7e5e4;border-radius:10px;padding:14px 16px;font-size:13px;line-height:1.55;color:#57534e">
${escapeHtml(p.note)}
</div>
<p style="margin:18px 0 0;font-size:12px;line-height:1.5;color:#78716c">Button not working? Copy this link into your browser:<br>
<a href="${escapeHtml(p.link)}" style="color:${BRAND_RED};word-break:break-all">${escapeHtml(p.link)}</a></p>
</td></tr>
</table>
</td></tr>
<tr><td align="center" style="padding:20px 16px 0;font-size:12px;line-height:1.6;color:#78716c">
${PORTAL_NAME} &middot; ${escapeHtml(ORG_NAME)}<br>
Questions? Email <a href="mailto:${SUPPORT_EMAIL}" style="color:#57534e">${SUPPORT_EMAIL}</a>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

/** "Forgot password?" email. */
export function passwordResetEmail(input: { name?: string | null; email: string; link: string; origin: string }) {
  const first = firstName(input.name);
  const greeting = first ? `Hi ${first},` : 'Hello,';
  const subject = `Reset your ${PORTAL_NAME} password`;
  const lead = `We received a request to reset the password for your ${PORTAL_NAME} account (${input.email}). Choose a new password with the button below.`;
  const note =
    "This link expires in 1 hour and can only be used once. If you didn't ask to reset your password, you can ignore this email: your password won't change.";
  const html = layout({
    origin: input.origin,
    preheader: `Choose a new password for your ${PORTAL_NAME} account.`,
    heading: 'Reset your password',
    greeting,
    paragraphs: [lead],
    buttonLabel: 'Choose a new password',
    link: input.link,
    note,
  });
  const text = [
    greeting,
    '',
    lead,
    '',
    input.link,
    '',
    note,
    '',
    `${PORTAL_NAME} · ${ORG_NAME}`,
    `Questions? ${SUPPORT_EMAIL}`,
  ].join('\n');
  return { subject, text, html };
}

/** "Your account is ready" (or admin-sent "set your password") email. */
export function accountInviteEmail(input: { name?: string | null; link: string; origin: string; isReset?: boolean }) {
  const first = firstName(input.name);
  const greeting = first ? `Hi ${first},` : 'Hello,';
  const loginUrl = `${input.origin}/login`;
  const subject = input.isReset ? `Set your ${PORTAL_NAME} password` : `Your ${PORTAL_NAME} account is ready`;
  const heading = input.isReset ? 'Set your password' : 'Your account is ready';
  const lead = input.isReset
    ? `Here is a link to set a new password for your ${PORTAL_NAME} account.`
    : `An account has been created for you on the ${PORTAL_NAME}. To get started, choose your password with the button below.`;
  const after = `After that, you'll be taken to the sign-in page (${loginUrl}). Sign in with this email address and your new password.`;
  const note =
    'This link can only be used once and expires after a while. If it has expired, use "Forgot password?" on the sign-in page. If you were not expecting this email, you can ignore it.';
  const html = layout({
    origin: input.origin,
    preheader: lead,
    heading,
    greeting,
    paragraphs: [lead, after],
    buttonLabel: 'Set my password',
    link: input.link,
    note,
  });
  const text = [greeting, '', lead, '', input.link, '', after, note, '', `${PORTAL_NAME} · ${ORG_NAME}`, `Questions? ${SUPPORT_EMAIL}`].join('\n');
  return { subject, text, html };
}
