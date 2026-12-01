import { publicOrigin } from '@/lib/mcp/origin';
import { MCP_SCOPES } from '@/lib/mcp/scopes';

export const dynamic = 'force-dynamic';

/** OAuth authorization-server metadata (RFC 8414) for the MCP connector sign-in. */
export async function GET(request: Request) {
  const origin = publicOrigin(request);
  return Response.json({
    issuer: origin,
    authorization_endpoint: `${origin}/admin/mcp/authorize`,
    token_endpoint: `${origin}/api/mcp/oauth/token`,
    registration_endpoint: `${origin}/api/mcp/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: MCP_SCOPES,
  });
}
