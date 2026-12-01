/**
 * MCP access tokens (SERVER-ONLY).
 *
 * Stored in `mcp_tokens` as a SHA-256 hash; the token itself is shown once
 * when it is created. A token stops working when it is revoked, when it
 * expires, or when the super-admin who created it is disabled or loses the
 * super-admin role.
 */
import { createHash, randomBytes } from 'crypto';
import { parseScopes, type McpScope } from './scopes';

export const TOKENS_COLLECTION = 'mcp_tokens';
const TOKEN_PREFIX = 'scago_mcp_';

export interface TokenRecord {
  id: string;
  name: string;
  scopes: McpScope[];
  createdBy: string;
  createdByUid: string;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string | null;
  lastUsedAt?: string | null;
  source: 'manual' | 'oauth';
  clientId?: string | null;
  clientName?: string | null;
  /** First characters of the token, so people can tell tokens apart. */
  hint: string;
}

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function generateRawToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString('base64url');
}

export function looksLikeToken(raw: string): boolean {
  return raw.startsWith(TOKEN_PREFIX) && raw.length > TOKEN_PREFIX.length + 20;
}

async function admin() {
  const { getAdminFirestore, getAdminAuth } = await import('@/lib/firebase-admin');
  return { db: getAdminFirestore(), auth: getAdminAuth() };
}

export async function createToken(input: {
  name: string;
  scopes: McpScope[];
  days: number;
  createdBy: { uid: string; email: string };
  source?: 'manual' | 'oauth';
  clientId?: string;
  clientName?: string;
}): Promise<{ token: string; record: TokenRecord }> {
  const scopes = parseScopes(input.scopes);
  if (scopes.length === 0) throw new Error('Pick at least one permission.');
  const days = Math.min(Math.max(Math.round(input.days || 30), 1), 365);
  const name = (input.name || '').trim().slice(0, 80) || 'MCP token';
  const raw = generateRawToken();
  const now = new Date();
  const { db } = await admin();
  const ref = db.collection(TOKENS_COLLECTION).doc();
  const record: TokenRecord = {
    id: ref.id,
    name,
    scopes,
    createdBy: input.createdBy.email.toLowerCase(),
    createdByUid: input.createdBy.uid,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + days * 86400_000).toISOString(),
    revokedAt: null,
    lastUsedAt: null,
    source: input.source || 'manual',
    clientId: input.clientId || null,
    clientName: input.clientName || null,
    hint: raw.slice(0, TOKEN_PREFIX.length + 4),
  };
  const { id: _id, ...stored } = record;
  await ref.set({ ...stored, tokenHash: hashToken(raw) });
  return { token: raw, record };
}

export async function listTokens(): Promise<TokenRecord[]> {
  const { db } = await admin();
  const snap = await db.collection(TOKENS_COLLECTION).orderBy('createdAt', 'desc').limit(200).get();
  return snap.docs.map((d) => {
    const { tokenHash: _h, ...rest } = d.data() as any;
    return { id: d.id, ...rest } as TokenRecord;
  });
}

export async function revokeToken(id: string, by: string): Promise<void> {
  const { db } = await admin();
  await db.collection(TOKENS_COLLECTION).doc(id).set(
    { revokedAt: new Date().toISOString(), revokedBy: by.toLowerCase() },
    { merge: true },
  );
}

export type TokenCheck =
  | { ok: true; record: TokenRecord }
  | { ok: false; reason: string };

/** Resolve a bearer token to its record, or say why it is not accepted. */
export async function verifyToken(raw: string): Promise<TokenCheck> {
  if (!looksLikeToken(raw)) return { ok: false, reason: 'Not an MCP token.' };
  const { db, auth } = await admin();
  const snap = await db.collection(TOKENS_COLLECTION).where('tokenHash', '==', hashToken(raw)).limit(1).get();
  if (snap.empty) return { ok: false, reason: 'Unknown token.' };
  const doc = snap.docs[0];
  const { tokenHash: _h, ...data } = doc.data() as any;
  const record = { id: doc.id, ...data, scopes: parseScopes(data.scopes) } as TokenRecord;
  if (record.revokedAt) return { ok: false, reason: 'Token revoked.' };
  if (!record.expiresAt || Date.parse(record.expiresAt) < Date.now()) return { ok: false, reason: 'Token expired.' };

  // The token only lives as long as its creator's super-admin access.
  try {
    const creator = await auth.getUser(record.createdByUid);
    if (creator.disabled || (creator.customClaims as any)?.role !== 'super-admin') {
      return { ok: false, reason: 'The super-admin who created this token no longer has that access.' };
    }
  } catch {
    return { ok: false, reason: 'The super-admin who created this token no longer exists.' };
  }

  const last = record.lastUsedAt ? Date.parse(record.lastUsedAt) : 0;
  if (Date.now() - last > 5 * 60_000) {
    doc.ref.set({ lastUsedAt: new Date().toISOString() }, { merge: true }).catch(() => {});
  }
  return { ok: true, record };
}
