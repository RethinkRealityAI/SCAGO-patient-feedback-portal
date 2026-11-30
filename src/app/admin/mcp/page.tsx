import { enforceSuperAdminOrRedirect } from '@/lib/server-auth';
import { McpAccessManager } from './mcp-access-manager';

export const dynamic = 'force-dynamic';

export default async function McpAccessPage() {
  await enforceSuperAdminOrRedirect();
  return <McpAccessManager />;
}
