/**
 * Minimal OAuth 2.1 authorization server so the MCP can be added as a
 * claude.ai connector (SERVER-ONLY). Authorization code + PKCE (S256) only,
 * public clients, dynamic client registration. The consent step is a portal
 * page that only a signed-in super-admin can approve; the access token it
 * issues is an ordinary MCP token (mcp_tokens) with the scopes they chose.
 */
import { createHash, randomBytes } from 'crypto';
import { parseScopes, type McpScope } from './scopes';
import { createToken } from './tokens';

export const CLIENTS_COLLECTION = 'mcp_oauth_clients';
export const CODES_COLLECTION = 'mcp_oauth_codes';
const CODE_TTL_MS = 5 * 60_000;

export interface OAuthClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
}

async function db() {
  const { getAdminFirestore } = await import('@/lib/firebase-admin');
  return getAdminFirestore();
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function isAllowedRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return createHash('sha256').update(verifier).digest('base64url') === challenge;
}

export async function registerClient(body: any): Promise<OAuthClient> {
  const uris: unknown = body?.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every((u) => typeof u === 'string' && isAllowedRedirectUri(u))) {
    throw new Error('redirect_uris must be 1-10 https URLs (or http://localhost).');
  }
  const client: OAuthClient = {
    client_id: `mcpc_${randomBytes(16).toString('hex')}`,
    client_name: String(body?.client_name || 'MCP client').slice(0, 100),
    redirect_uris: uris as string[],
  };
  await (await db()).collection(CLIENTS_COLLECTION).doc(client.client_id).set({ ...client, createdAt: new Date().toISOString() });
  return client;
}

export async function getClient(clientId: string): Promise<OAuthClient | null> {
  if (!/^mcpc_[a-f0-9]{32}$/.test(clientId || '')) return null;
  const snap = await (await db()).collection(CLIENTS_COLLECTION).doc(clientId).get();
  return snap.exists ? (snap.data() as OAuthClient) : null;
}

export async function issueCode(input: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: McpScope[];
  days: number;
  tokenName: string;
  approvedBy: { uid: string; email: string };
}): Promise<string> {
  const code = randomBytes(32).toString('base64url');
  await (await db()).collection(CODES_COLLECTION).doc(sha256(code)).set({
    ...input,
    scopes: parseScopes(input.scopes),
    expiresAt: Date.now() + CODE_TTL_MS,
    used: false,
  });
  return code;
}

export class OAuthError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export async function exchangeCode(input: { code: string; clientId: string; redirectUri: string; verifier: string }) {
  const firestore = await db();
  const ref = firestore.collection(CODES_COLLECTION).doc(sha256(input.code || ''));
  const grant = await firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new OAuthError('invalid_grant', 'Unknown code.');
    const g = snap.data() as any;
    if (g.used) throw new OAuthError('invalid_grant', 'Code already used.');
    tx.update(ref, { used: true, usedAt: new Date().toISOString() });
    return g;
  });
  if (grant.expiresAt < Date.now()) throw new OAuthError('invalid_grant', 'Code expired.');
  if (grant.clientId !== input.clientId) throw new OAuthError('invalid_grant', 'Code was issued to another client.');
  if (grant.redirectUri !== input.redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri mismatch.');
  if (!pkceMatches(input.verifier || '', grant.codeChallenge)) throw new OAuthError('invalid_grant', 'PKCE verification failed.');

  const client = await getClient(grant.clientId);
  const { token, record } = await createToken({
    name: grant.tokenName,
    scopes: grant.scopes,
    days: grant.days,
    createdBy: grant.approvedBy,
    source: 'oauth',
    clientId: grant.clientId,
    clientName: client?.client_name,
  });
  return {
    access_token: token,
    token_type: 'Bearer',
    expires_in: Math.floor((Date.parse(record.expiresAt) - Date.now()) / 1000),
    scope: record.scopes.join(' '),
  };
}
