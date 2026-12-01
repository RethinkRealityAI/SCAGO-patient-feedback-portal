/**
 * The PHI boundary.
 *
 * Anything an MCP tool returns is sent to an AI model, so records about the
 * people SCAGO supports must never be returned. These collections hold such
 * records. Tools may only touch them through stats.ts, which reads the few
 * fields it needs on the server and returns suppressed counts, never rows.
 *
 * phi.test.ts checks that no other MCP module names these collections.
 */
export const PHI_COLLECTIONS = [
  'patients',
  'patient_interactions',
  'patient_documents',
  'patient_audit_log',
  'patient_form_requests',
  'patient_intake_conversions',
  'submissions', // surveys/{id}/submissions — every form response
  'heldSubmissions', // surveys/{id}/heldSubmissions — responses held as possible spam
  'feedback', // legacy hospital feedback responses
  'yep_participants',
  'yep_mentors',
  'yep_messages',
  'yep_meetings',
  'yep_advisor_meetings',
  'yep_workshop_attendance',
  'yep-form-submissions',
  'emailLogs',
  'program_reports',
] as const;

/** Form keys that decide where responses are sent. Only routing tools may change them. */
export const ROUTING_KEYS = ['emailNotifications', 'webhookEnabled', 'webhookUrl', 'webhookSecret'] as const;

/** Form keys never returned to the model. */
export const SECRET_KEYS = ['webhookSecret', 'secret'] as const;

export function isPhiPath(path: string): boolean {
  const segments = path.split('/').filter(Boolean);
  // Collection names sit at even indexes (0, 2, ...).
  return segments.some((seg, i) => i % 2 === 0 && (PHI_COLLECTIONS as readonly string[]).includes(seg));
}

/** Throws if a write plan or a generic read would touch patient-level data. */
export function assertNotPhiPath(path: string): void {
  if (isPhiPath(path)) {
    throw new Error(`Refused: ${path} holds patient-level data, which never leaves the portal.`);
  }
}

/** Replace secret values with a mask, recursively. */
export function maskSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => maskSecrets(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = (SECRET_KEYS as readonly string[]).includes(k) && v ? '••••••' : maskSecrets(v);
    }
    return out as T;
  }
  return value;
}
