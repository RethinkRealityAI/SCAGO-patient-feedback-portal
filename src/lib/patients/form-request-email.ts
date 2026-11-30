/**
 * The email that carries a "Send a form" link. Deliberately says nothing about
 * the person's health or why we support them: only their first name, the form
 * name and the link.
 */
import nodemailer from 'nodemailer';

function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

export function formRequestEmail(input: { firstName: string; formTitle: string; link: string; note?: string; senderName: string }) {
    const greeting = input.firstName ? `Hi ${input.firstName},` : 'Hello,';
    const note = (input.note || '').trim().slice(0, 600);
    const subject = `Please fill in: ${input.formTitle}`;
    const text = [
        greeting,
        '',
        `The SCAGO patient support team has asked you to fill in the ${input.formTitle}. It takes a few minutes.`,
        ...(note ? ['', note] : []),
        '',
        input.link,
        '',
        'This link is personal to you, so please do not forward it. If you have questions, just reply to this email.',
        '',
        `${input.senderName}`,
        'Sickle Cell Awareness Group of Ontario (SCAGO)',
    ].join('\n');
    const html = `<!doctype html><html><body style="margin:0;background:#f5f5f4;font-family:Arial,Helvetica,sans-serif;color:#1c1917">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#C8262A;color:#fff;padding:20px 28px;font-size:18px;font-weight:bold">SCAGO Patient Support</td></tr>
<tr><td style="padding:28px;font-size:15px;line-height:1.6">
<p style="margin:0 0 16px">${escapeHtml(greeting)}</p>
<p style="margin:0 0 16px">The SCAGO patient support team has asked you to fill in the <strong>${escapeHtml(input.formTitle)}</strong>. It takes a few minutes.</p>
${note ? `<p style="margin:0 0 16px;white-space:pre-line">${escapeHtml(note)}</p>` : ''}
<p style="margin:24px 0;text-align:center"><a href="${escapeHtml(input.link)}" style="display:inline-block;background:#C8262A;color:#fff;text-decoration:none;font-weight:bold;padding:12px 24px;border-radius:8px">Open the form</a></p>
<p style="margin:0 0 16px;font-size:13px;color:#57534e">This link is personal to you, so please do not forward it. If you have questions, just reply to this email.</p>
<p style="margin:0">${escapeHtml(input.senderName)}<br>Sickle Cell Awareness Group of Ontario (SCAGO)</p>
</td></tr></table></td></tr></table></body></html>`;
    return { subject, text, html };
}

export async function sendFormRequestEmail(input: { to: string; replyTo?: string; firstName: string; formTitle: string; link: string; note?: string; senderName: string }): Promise<{ success: boolean; error?: string }> {
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASSWORD;
    if (!user || !pass) return { success: false, error: 'Email is not set up on this site yet. Copy the link and send it yourself instead.' };
    const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST || 'smtp.ionos.com',
        port: Number(process.env.SMTP_PORT || 587),
        secure: false,
        auth: { user, pass },
    });
    const { subject, text, html } = formRequestEmail(input);
    try {
        await transporter.sendMail({ from: `"SCAGO Patient Support" <${user}>`, to: input.to, replyTo: input.replyTo, subject, text, html });
        return { success: true };
    } catch (error) {
        console.error('[sendFormRequestEmail] Failed:', error instanceof Error ? error.message : error);
        return { success: false, error: 'The email could not be sent. Copy the link and send it yourself instead.' };
    }
}
