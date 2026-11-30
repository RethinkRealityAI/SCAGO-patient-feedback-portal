/**
 * Every MCP call is written to `mcp_audit_log` (server-only collection).
 * Inputs are stored as a short summary; secrets are masked.
 */
import { maskSecrets } from './phi';

export const AUDIT_COLLECTION = 'mcp_audit_log';

export interface AuditEntry {
  at: string;
  tokenId: string | null;
  tokenName: string | null;
  createdBy: string | null;
  tool: string;
  mode: 'read' | 'preview' | 'apply' | 'denied' | 'error' | 'auth';
  ok: boolean;
  input?: string;
  message?: string;
  changeId?: string;
  ip?: string;
  durationMs?: number;
}

export function summarizeInput(args: unknown, max = 1500): string {
  try {
    const s = JSON.stringify(maskSecrets(args ?? {}));
    return s.length > max ? `${s.slice(0, max)}… (${s.length} chars)` : s;
  } catch {
    return '(unserializable)';
  }
}

export async function writeAudit(entry: AuditEntry): Promise<void> {
  try {
    const { getAdminFirestore } = await import('@/lib/firebase-admin');
    const clean = Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined));
    await getAdminFirestore().collection(AUDIT_COLLECTION).add(clean);
  } catch (err) {
    // Never fail a call because logging failed, but make it visible.
    console.error('[mcp] audit write failed', err);
  }
}

export async function readAudit(limit = 50, tool?: string): Promise<Array<AuditEntry & { id: string }>> {
  const { getAdminFirestore } = await import('@/lib/firebase-admin');
  let q = getAdminFirestore().collection(AUDIT_COLLECTION).orderBy('at', 'desc').limit(Math.min(Math.max(limit, 1), 500));
  const snap = await q.get();
  const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as AuditEntry) }));
  return tool ? rows.filter((r) => r.tool === tool) : rows;
}
