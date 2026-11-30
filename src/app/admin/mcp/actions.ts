'use server';

/**
 * Super-admin actions behind Admin > MCP access: tokens, OAuth approval,
 * and read-only views of the MCP audit log and change history.
 */
import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/server-auth';
import { readAudit, type AuditEntry } from '@/lib/mcp/audit';
import { getClient, isAllowedRedirectUri, issueCode } from '@/lib/mcp/oauth';
import { CHANGES_COLLECTION } from '@/lib/mcp/plan';
import { parseScopes } from '@/lib/mcp/scopes';
import { createToken, listTokens, revokeToken, type TokenRecord } from '@/lib/mcp/tokens';

async function superAdmin() {
  const session = await getServerSession();
  if (!session || session.role !== 'super-admin') throw new Error('Only super-admins can manage MCP access.');
  return session;
}

export async function getMcpAccessData(): Promise<{
  tokens: TokenRecord[];
  audit: Array<AuditEntry & { id: string }>;
  changes: Array<{ id: string; at: string; tool: string; actor: string; summary: string; revertedAt: string | null }>;
  enabled: boolean;
}> {
  await superAdmin();
  const { getAdminFirestore } = await import('@/lib/firebase-admin');
  const [tokens, audit, changes] = await Promise.all([
    listTokens(),
    readAudit(100),
    getAdminFirestore().collection(CHANGES_COLLECTION).orderBy('at', 'desc').limit(50).get(),
  ]);
  const { mcpEnabled } = await import('@/lib/mcp/config');
  return {
    tokens,
    audit,
    changes: changes.docs.map((d) => {
      const c = d.data();
      return { id: d.id, at: c.at, tool: c.tool, actor: c.actor, summary: c.summary, revertedAt: c.revertedAt || null };
    }),
    enabled: mcpEnabled(),
  };
}

export async function createMcpToken(input: { name: string; scopes: string[]; days: number }): Promise<{ token: string } | { error: string }> {
  try {
    const session = await superAdmin();
    const { token } = await createToken({ name: input.name, scopes: parseScopes(input.scopes), days: input.days, createdBy: { uid: session.uid, email: session.email } });
    return { token };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

export async function revokeMcpToken(id: string): Promise<{ ok: true } | { error: string }> {
  try {
    const session = await superAdmin();
    await revokeToken(id, session.email);
    return { ok: true };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/** Consent screen "Allow": issue an authorization code and send the browser back to the client. */
export async function approveMcpConnection(form: FormData): Promise<void> {
  const session = await superAdmin();
  const clientId = String(form.get('client_id') || '');
  const redirectUri = String(form.get('redirect_uri') || '');
  const state = String(form.get('state') || '');
  const challenge = String(form.get('code_challenge') || '');
  const client = await getClient(clientId);
  if (!client || !client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri) || !challenge) {
    throw new Error('This connection request is not valid. Start again from the app you are connecting.');
  }
  const scopes = parseScopes(form.getAll('scope'));
  const target = new URL(redirectUri);
  if (scopes.length === 0) {
    target.searchParams.set('error', 'access_denied');
  } else {
    const code = await issueCode({
      clientId,
      redirectUri,
      codeChallenge: challenge,
      scopes,
      days: Number(form.get('days') || 30),
      tokenName: `${client.client_name} (connector)`,
      approvedBy: { uid: session.uid, email: session.email },
    });
    target.searchParams.set('code', code);
  }
  if (state) target.searchParams.set('state', state);
  redirect(target.toString());
}

export async function denyMcpConnection(form: FormData): Promise<void> {
  await superAdmin();
  const client = await getClient(String(form.get('client_id') || ''));
  const redirectUri = String(form.get('redirect_uri') || '');
  if (!client || !client.redirect_uris.includes(redirectUri)) redirect('/admin/mcp');
  const target = new URL(redirectUri);
  target.searchParams.set('error', 'access_denied');
  const state = String(form.get('state') || '');
  if (state) target.searchParams.set('state', state);
  redirect(target.toString());
}
