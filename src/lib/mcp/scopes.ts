/**
 * What an MCP token may do. A token carries a list of these; each tool needs
 * exactly one. None of them grants access to patient-level data: no such
 * scope exists (see phi.ts).
 */
export const MCP_SCOPES = [
  'read',
  'forms:write',
  'regions:write',
  'users:write',
  'settings:write',
  'routing:write',
] as const;

export type McpScope = (typeof MCP_SCOPES)[number];

export const SCOPE_INFO: Record<McpScope, { label: string; description: string; sensitive?: boolean }> = {
  read: {
    label: 'Read',
    description: 'Forms, regions, users, settings, aggregate statistics and the MCP audit log.',
  },
  'forms:write': {
    label: 'Edit forms',
    description: 'Create, edit, duplicate, archive and delete forms (not where their responses are sent).',
  },
  'regions:write': {
    label: 'Edit regions',
    description: 'Region list, city-to-region map and the region access policy.',
  },
  'users:write': {
    label: 'Manage users',
    description: 'Invite staff, change roles and access, disable or delete accounts.',
    sensitive: true,
  },
  'settings:write': {
    label: 'Edit settings',
    description: 'Navigation and profile page settings.',
  },
  'routing:write': {
    label: 'Change where responses go',
    description: 'Form email recipients, regional contacts and webhooks. These decide where patient data is sent.',
    sensitive: true,
  },
};

/** Scopes pre-ticked when a token is created: everything except the sensitive ones. */
export const DEFAULT_SCOPES: McpScope[] = MCP_SCOPES.filter((s) => !SCOPE_INFO[s].sensitive);

export function isScope(value: unknown): value is McpScope {
  return typeof value === 'string' && (MCP_SCOPES as readonly string[]).includes(value);
}

export function parseScopes(value: unknown): McpScope[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/) : [];
  return [...new Set(raw.filter(isScope))];
}
