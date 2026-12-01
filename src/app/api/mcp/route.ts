/**
 * Remote MCP endpoint for portal administration (Streamable HTTP, stateless).
 * Design and PHI boundary: docs/MCP-ADMIN.md.
 */
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { getAdminAuth, getAdminFirestore } from '@/lib/firebase-admin';
import { writeAudit } from '@/lib/mcp/audit';
import { mcpEnabled } from '@/lib/mcp/config';
import { publicOrigin, resourceMetadataUrl } from '@/lib/mcp/origin';
import { createMcpServer } from '@/lib/mcp/server';
import { verifyToken } from '@/lib/mcp/tokens';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function clientIp(request: Request): string | undefined {
  return request.headers.get('x-nf-client-connection-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || undefined;
}

function unauthorized(request: Request, description: string) {
  return new Response(JSON.stringify({ error: 'invalid_token', error_description: description }), {
    status: 401,
    headers: {
      'Content-Type': 'application/json',
      'WWW-Authenticate': `Bearer error="invalid_token", error_description="${description.replace(/"/g, "'")}", resource_metadata="${resourceMetadataUrl(request)}"`,
    },
  });
}

async function handle(request: Request): Promise<Response> {
  if (!mcpEnabled()) {
    return new Response(JSON.stringify({ error: 'The portal MCP is switched off (MCP_ENABLED).' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  }

  const header = request.headers.get('authorization') || '';
  const raw = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!raw) return unauthorized(request, 'Sign in required.');

  const check = await verifyToken(raw);
  if (!check.ok) {
    await writeAudit({ at: new Date().toISOString(), tokenId: null, tokenName: null, createdBy: null, tool: '(connect)', mode: 'auth', ok: false, message: check.reason, ip: clientIp(request) });
    return unauthorized(request, check.reason);
  }

  const token = check.record;
  const server = createMcpServer(
    { token, db: getAdminFirestore(), auth: getAdminAuth(), actor: `mcp:${token.name} (${token.createdBy})`, origin: publicOrigin(request) },
    { ip: clientIp(request) },
  );
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  // Stateless: a fresh server and transport per request, nothing kept between calls.
  return transport.handleRequest(request);
}

export async function POST(request: Request) {
  return handle(request);
}

/** No server-initiated stream in stateless mode. */
export async function GET() {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}

export async function DELETE() {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}
