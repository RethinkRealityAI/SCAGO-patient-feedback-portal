/**
 * "Your portal account is ready" email with a one-time set-password link,
 * sent by the portal itself (existing SMTP_* settings). The link never goes
 * back to the MCP client: it is a credential, so only the account owner
 * receives it.
 *
 * Uses the shared branded template + the portal's own /auth/action page
 * (src/lib/auth), so it matches the "Forgot password?" email.
 */
import { sendAccountInviteEmail } from '@/lib/auth/send-account-email';

export { accountInviteEmail as welcomeEmail } from '@/lib/auth/branded-email';

/** Generate a set-password link for the account and email it to its owner. */
export async function sendWelcomeEmail(
  auth: import('firebase-admin/auth').Auth,
  input: { email: string; name?: string | null; origin: string; isReset?: boolean },
): Promise<{ sent: boolean; error?: string }> {
  const res = await sendAccountInviteEmail(auth, input);
  return { sent: res.sent, error: res.error };
}
