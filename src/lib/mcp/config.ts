/**
 * Settings for the admin MCP server (src/app/api/mcp). Everything here is read
 * from environment variables so it can be changed on Netlify without a deploy
 * of new code.
 */
import { createHash } from 'crypto';

/** Kill switch. The MCP answers only when MCP_ENABLED is "true". */
export function mcpEnabled(): boolean {
  return (process.env.MCP_ENABLED || '').trim().toLowerCase() === 'true';
}

function list(value: string | undefined, fallback: string[]): string[] {
  if (value === undefined) return fallback;
  return value
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Email domains that may receive patient data: form notification recipients,
 * regional contacts, and anyone given an admin role through the MCP.
 */
export function allowedEmailDomains(): string[] {
  return list(process.env.MCP_ALLOWED_EMAIL_DOMAINS, ['sicklecellanemia.ca']);
}

/**
 * Hosts a webhook may point at. Webhooks send every submission out of the
 * portal, so by default none are allowed and the MCP can only turn them off.
 */
export function allowedWebhookHosts(): string[] {
  return list(process.env.MCP_ALLOWED_WEBHOOK_HOSTS, []);
}

export function isAllowedEmail(email: string, domains = allowedEmailDomains()): boolean {
  const at = email.lastIndexOf('@');
  if (at < 1) return false;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return domains.some((d) => domain === d);
}

/**
 * Secret used to sign preview confirmation codes. MCP_SIGNING_SECRET when set,
 * otherwise derived from the Firebase service-account key the app already has
 * (same approach as src/lib/cron-auth.ts, with a different label).
 */
export function signingSecret(): string {
  if (process.env.MCP_SIGNING_SECRET) return process.env.MCP_SIGNING_SECRET;
  const email = process.env.FIREBASE_CLIENT_EMAIL || '';
  const key = process.env.FIREBASE_PRIVATE_KEY || process.env.FIREBASE_PRIVATE_KEY_BASE64 || '';
  if (!email || !key) {
    throw new Error('MCP signing secret unavailable: set MCP_SIGNING_SECRET or the Firebase service-account variables.');
  }
  return createHash('sha256').update(`scago-mcp:${email}:${key}`).digest('hex');
}

/** Minutes a preview's confirmation code stays valid. */
export const CONFIRM_TTL_MINUTES = 15;

/** Calls per token per minute. */
export const RATE_LIMIT_PER_MINUTE = 60;

/** Smallest count shown as a number in statistics; smaller ones become "<5". */
export const MIN_CELL_SIZE = 5;
