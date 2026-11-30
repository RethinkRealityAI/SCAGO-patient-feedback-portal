import { mcpEnabled } from '@/lib/mcp/config';
import { exchangeCode, OAuthError } from '@/lib/mcp/oauth';
import { checkRateLimit, getRateLimitKey } from '@/lib/rate-limiter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

/** OAuth token endpoint: authorization_code + PKCE only. */
export async function POST(request: Request) {
  if (!mcpEnabled()) return Response.json({ error: 'not_found' }, { status: 404 });
  if (!checkRateLimit(`mcp-token:${getRateLimitKey(request)}`, { maxRequests: 30, windowMs: 60_000 }).allowed) {
    return Response.json({ error: 'slow_down' }, { status: 429, headers });
  }
  const type = request.headers.get('content-type') || '';
  const params = type.includes('application/json')
    ? new URLSearchParams(Object.entries(await request.json().catch(() => ({}))).map(([k, v]) => [k, String(v)]))
    : new URLSearchParams(await request.text());

  if (params.get('grant_type') !== 'authorization_code') {
    return Response.json({ error: 'unsupported_grant_type' }, { status: 400, headers });
  }
  try {
    const result = await exchangeCode({
      code: params.get('code') || '',
      clientId: params.get('client_id') || '',
      redirectUri: params.get('redirect_uri') || '',
      verifier: params.get('code_verifier') || '',
    });
    return Response.json(result, { headers });
  } catch (err) {
    if (err instanceof OAuthError) return Response.json({ error: err.code, error_description: err.message }, { status: 400, headers });
    console.error('[mcp oauth] token exchange failed', err);
    return Response.json({ error: 'server_error' }, { status: 500, headers });
  }
}
