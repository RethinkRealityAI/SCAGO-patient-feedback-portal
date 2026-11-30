import { publicOrigin, resourceUrl } from '@/lib/mcp/origin';
import { MCP_SCOPES } from '@/lib/mcp/scopes';

export const dynamic = 'force-dynamic';

/** OAuth protected-resource metadata (RFC 9728) for /api/mcp. */
export async function GET(request: Request) {
  return Response.json({
    resource: resourceUrl(request),
    authorization_servers: [publicOrigin(request)],
    scopes_supported: MCP_SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: 'SCAGO portal admin',
  });
}
