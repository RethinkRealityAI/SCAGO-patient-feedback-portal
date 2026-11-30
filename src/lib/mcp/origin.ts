/** The portal's public origin, as MCP clients see it. */
export function publicOrigin(request: Request): string {
  const configured = process.env.MCP_PUBLIC_URL || process.env.URL;
  if (configured) return configured.replace(/\/+$/, '');
  return new URL(request.url).origin;
}

export function resourceUrl(request: Request): string {
  return `${publicOrigin(request)}/api/mcp`;
}

export function resourceMetadataUrl(request: Request): string {
  return `${publicOrigin(request)}/.well-known/oauth-protected-resource/api/mcp`;
}
