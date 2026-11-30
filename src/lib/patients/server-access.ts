/**
 * Who may touch patient records, and how far (SERVER-ONLY).
 *
 * Every patient server action goes through `requirePatientActor()`. A server
 * action is a public endpoint: the /patients page guard does not protect it,
 * so the permission check has to live here too. Rules:
 * - super-admin: everything.
 * - admin: only with the "patient-management" page permission, and (when a
 *   region scope applies) only patients in their regions or not yet assigned.
 * - anyone else: refused.
 *
 * Also records the patient audit trail (who did what, never what the record says).
 */
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminFirestore } from '@/lib/firebase-admin';
import { getServerSession, type ServerSession } from '@/lib/server-auth';
import type { RegionAccessPolicyMode } from '@/app/admin/user-actions';

export const PATIENT_PERMISSION = 'patient-management';
export const PATIENT_AUDIT_COLLECTION = 'patient_audit_log';

export interface PatientActor extends ServerSession {
    isSuperAdmin: boolean;
    /** Regions this person may see, or null for every region. */
    regionScope: string[] | null;
    mode: RegionAccessPolicyMode;
}

interface PermissionsDoc {
    routesByEmail?: Record<string, string[]>;
    regionsByEmail?: Record<string, string[]>;
    regionAccessPolicy?: { mode?: string };
}

/** Whether a region scope applies (mirrors the long-standing dashboard rule). */
export function hasRegionScope(mode: RegionAccessPolicyMode, allowedRegions: string[]): boolean {
    return mode === 'strict' || allowedRegions.length > 0;
}

/**
 * Whether a patient in `region` is visible under `regionScope`.
 * Unassigned ("Unknown") patients stay visible so they can be routed; in strict
 * mode someone with no regions sees nothing else.
 */
export function canSeeRegion(
    region: string | undefined,
    regionScope: string[] | null,
    mode: RegionAccessPolicyMode = 'legacy'
): boolean {
    if (regionScope === null) return true;
    if (!region) return false;
    if (region === 'Unknown') return true;
    if (mode === 'strict' && regionScope.length === 0) return false;
    return regionScope.length === 0 || regionScope.includes(region);
}

export async function requirePatientActor(): Promise<PatientActor> {
    const session = await getServerSession();
    if (!session) throw new Error('Unauthorized: authentication required');
    if (session.role === 'super-admin') {
        return { ...session, isSuperAdmin: true, regionScope: null, mode: 'legacy' };
    }
    if (session.role !== 'admin') throw new Error('Unauthorized: admin access required');

    const snap = await getAdminFirestore().collection('config').doc('page_permissions').get();
    const data = (snap.exists ? snap.data() : {}) as PermissionsDoc;
    const email = session.email.toLowerCase();
    const routes = data.routesByEmail?.[email] || [];
    if (!routes.includes(PATIENT_PERMISSION)) {
        throw new Error('Unauthorized: patient management access required');
    }
    const mode: RegionAccessPolicyMode = data.regionAccessPolicy?.mode === 'strict' ? 'strict' : 'legacy';
    const allowedRegions = data.regionsByEmail?.[email] || [];
    return {
        ...session,
        isSuperAdmin: false,
        regionScope: hasRegionScope(mode, allowedRegions) ? allowedRegions : null,
        mode,
    };
}

export async function requireSuperAdminActor(): Promise<PatientActor> {
    const actor = await requirePatientActor();
    if (!actor.isSuperAdmin) throw new Error('Unauthorized: super admin access required');
    return actor;
}

export function actorCanSee(actor: PatientActor, region: string | undefined): boolean {
    return canSeeRegion(region, actor.regionScope, actor.mode);
}

export type PatientAuditAction =
    | 'patient.create'
    | 'patient.update'
    | 'patient.delete'
    | 'patient.link'
    | 'patient.unlink'
    | 'patient.region_assign'
    | 'patient.import'
    | 'patient.export'
    | 'report.export'
    | 'document.upload'
    | 'document.open'
    | 'document.delete'
    | 'patient.form_request'
    | 'interaction.create'
    | 'interaction.update'
    | 'interaction.delete';

/**
 * Append to the patient audit trail. Records who, what action, when and which
 * record ids; never names, notes or other contents. Best effort: an audit write
 * failure is logged but never blocks the coordinator's work.
 */
export async function logPatientAudit(
    actor: Pick<ServerSession, 'email' | 'uid'>,
    action: PatientAuditAction,
    details: { patientIds?: string[]; count?: number; meta?: Record<string, string | number | boolean> } = {}
): Promise<void> {
    try {
        const ids = (details.patientIds || []).filter(Boolean);
        await getAdminFirestore().collection(PATIENT_AUDIT_COLLECTION).add({
            action,
            actorEmail: actor.email,
            actorUid: actor.uid,
            // Cap the stored id list; the count still says how many were touched.
            patientIds: ids.slice(0, 200),
            count: details.count ?? ids.length,
            ...(details.meta ? { meta: details.meta } : {}),
            at: FieldValue.serverTimestamp(),
        });
    } catch (error) {
        console.warn('[patients] audit log write failed for', action, error instanceof Error ? error.message : '');
    }
}
