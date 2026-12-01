import { mcpEnabled } from '@/lib/mcp/config';
import { registerClient } from '@/lib/mcp/oauth';
import { checkRateLimit, getRateLimitKey } from '@/lib/rate-limiter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** OAuth dynamic client registration (RFC 7591), public clients only. */
export async function POST(request: Request) {
  if (!mcpEnabled()) return Response.json({ error: 'not_found' }, { status: 404 });
  if (!checkRateLimit(`mcp-register:${getRateLimitKey(request)}`, { maxRequests: 10, windowMs: 60 * 60_000 }).allowed) {
    return Response.json({ error: 'slow_down' }, { status: 429 });
  }
  try {
    const client = await registerClient(await request.json());
    return Response.json(
      { ...client, token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'], client_id_issued_at: Math.floor(Date.now() / 1000) },
      { status: 201 },
    );
  } catch (err) {
    return Response.json({ error: 'invalid_client_metadata', error_description: (err as Error).message }, { status: 400 });
  }
}
