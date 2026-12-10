'use server';

import { getAdminFirestore, getAdminStorage } from '@/lib/firebase-admin';
import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import {
    patientSchema,
    patientFormSchema,
    Patient,
    PatientInteraction,
    PatientDocument,
    type PatientRelationship,
    type RelationshipType,
    RELATIONSHIP_TYPES,
    type RegionSource,
} from '@/types/patient';
import { getRegions } from '@/app/admin/user-actions';
import {
    requirePatientActor,
    requireSuperAdminActor,
    actorCanSee,
    logPatientAudit,
    type PatientActor,
} from '@/lib/patients/server-access';
import { revalidatePath } from 'next/cache';
import { interactionSchema } from '@/types/patient';
import { fetchAllSubmissionsAdmin } from '@/lib/submission-utils';
import {
    normalizeCityValue,
    resolveRegionFromCityAsync,
    DEFAULT_CITY_TO_REGION,
    type CityToRegionMap,
} from '@/lib/city-to-region';
import { ontarioHospitals } from '@/lib/hospital-names';
import { ontarioCities } from '@/lib/location-data';
import { createHash, randomUUID } from 'crypto';
import { suggestRegion, postalPrefix, slugify, type RegionContext, type RegionSuggestion } from '@/lib/patients/region-suggest';
import { toCsv } from '@/lib/patients/csv';
import { isPlaceholderDob, toDateInput } from '@/lib/patients/dates';
import type { ImportRow } from '@/lib/patients/import';
import type { ActivityPoint } from '@/lib/patients/overview';
import { buildReport, reportColumnLabel, REPORT_COLUMNS, type ReportFilters, type ReportResult } from '@/lib/patients/report';
import { generatePatientReportPdf } from '@/lib/patients/report-pdf';
import { normalizeName, nameSimilarity, findDuplicates, splitName, type DuplicateMatch } from '@/lib/patients/name-utils';
import { FORM_REQUESTS_COLLECTION, FORM_REQUEST_TTL_DAYS, isConsentForm, newRequestToken, recordFromDoc, type FormRequestRecord } from '@/lib/patients/form-requests';
import { sendFormRequestEmail } from '@/lib/patients/form-request-email';
import { getPortalUrl } from '@/lib/submission-email-template';
import { INVERSE_RELATIONSHIP, relationshipLabel, removeRelationship, upsertRelationship } from '@/lib/patients/relationships';
import type { CollateProgramReportInput, ProgramReportData, ProgramReportSupportCounts } from '@/types/program-report';

// Collection References
const PATIENTS_COLLECTION = 'patients';
const INTERACTIONS_COLLECTION = 'patient_interactions';
const DOCUMENTS_COLLECTION = 'patient_documents';
const INTAKE_CONVERSIONS_COLLECTION = 'patient_intake_conversions';
const REGION_MAPPINGS_DOC = 'region_mappings';

/**
 * The signed-in coordinator, with their patient permission and region scope.
 * Server actions are public endpoints, so this re-checks the
 * "patient-management" permission rather than trusting the page guard.
 */
async function getCurrentUser(): Promise<PatientActor> {
    return requirePatientActor();
}

// Helper to convert Firestore dates to JS Dates (Admin SDK version)
function convertDates(data: any): any {
    if (!data) return data;
    const result = { ...data };
    for (const key in result) {
        if (result[key] && typeof result[key].toDate === 'function') {
            result[key] = result[key].toDate();
        } else if (result[key] && typeof result[key] === 'object' && !Array.isArray(result[key])) {
            result[key] = convertDates(result[key]);
        }
    }
    return result;
}

function matchesPatientFilters(
    patient: Patient,
    filters?: { hospital?: string; status?: string; region?: string }
): boolean {
    if (filters?.hospital && patient.hospital !== filters.hospital) return false;
    if (filters?.status && patient.caseStatus !== filters.status) return false;
    if (filters?.region && patient.region !== filters.region) return false;
    return true;
}

/**
 * Verify the current user can access the patient.
 * Super-admin: full access. Admin: patient region must be in their scope or Unknown.
 * Unknown ids and out-of-scope patients look the same ("not found") on purpose.
 */
async function assertPatientAccess(patientId: string, actor: PatientActor): Promise<FirebaseFirestore.DocumentData> {
    const firestore = getAdminFirestore();
    const docSnap = await firestore.collection(PATIENTS_COLLECTION).doc(patientId).get();
    if (!docSnap.exists) throw new Error('Patient not found');
    const data = docSnap.data() || {};
    if (!actorCanSee(actor, data.region as string | undefined)) throw new Error('Patient not found');
    return data;
}

/** Keep only the patient ids the current user can access (region-based). */
async function filterToAccessiblePatientIds(
    firestore: Firestore,
    patientIds: string[],
    actor: PatientActor
): Promise<string[]> {
    const unique = Array.from(new Set(patientIds.filter(Boolean)));
    if (unique.length === 0) return [];
    const batchSize = 100;
    const allowed: string[] = [];
    for (let i = 0; i < unique.length; i += batchSize) {
        const refs = unique.slice(i, i + batchSize).map(id => firestore.collection(PATIENTS_COLLECTION).doc(id));
        const snaps = await firestore.getAll(...refs);
        snaps.forEach((snap) => {
            if (snap.exists && actorCanSee(actor, snap.data()?.region as string | undefined)) allowed.push(snap.id);
        });
    }
    return allowed;
}

// --- Patient Actions ---

interface RegionResolutionContext extends RegionContext {
    regions: string[];
}

async function loadRegionContext(firestore: Firestore): Promise<RegionResolutionContext> {
    const regions = await getRegions();
    const saved = await getRegionMappingsForResolution(firestore);
    return {
        regions,
        validRegions: regions,
        cityToRegion: { ...DEFAULT_CITY_TO_REGION, ...saved } as Record<string, string>,
        cityLabels: ontarioCities,
    };
}

/**
 * The region fields to store for a record. Only a super-admin can pick a
 * region by hand; for everyone else it comes from the person's city, postal
 * code, hospital or address. When that is only a guess, the record stays
 * "Unknown" and is flagged for an admin to confirm in the review queue.
 */
function resolveRegionFields(
    input: { city?: unknown; postalCode?: string | null; hospital?: string | null; address?: string | null },
    ctx: RegionResolutionContext,
    actor: PatientActor,
    requestedRegion?: string
): Pick<Patient, 'region' | 'regionSource' | 'regionNeedsReview'> & { suggestion: RegionSuggestion } {
    const suggestion = suggestRegion(input, ctx);
    if (actor.isSuperAdmin && requestedRegion && requestedRegion !== 'Unknown' && ctx.regions.includes(requestedRegion)) {
        return { region: requestedRegion, regionSource: 'manual', regionNeedsReview: false, suggestion };
    }
    if (suggestion.confidence === 'certain') {
        return { region: suggestion.region, regionSource: suggestion.source || 'intake_city', regionNeedsReview: false, suggestion };
    }
    return { region: 'Unknown', regionSource: undefined, regionNeedsReview: true, suggestion };
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
    Object.keys(obj).forEach((key) => {
        if (obj[key] === undefined) delete obj[key];
    });
    return obj;
}

/** Fields a coordinator may never set directly; the server owns them. */
const SERVER_OWNED_FIELDS = [
    'id', 'createdBy', 'createdByUid', 'createdAt', 'updatedAt', 'lastInteraction', 'nextFollowUpDate',
    'relationships', 'sourceSubmissionId', 'sourceSurveyId', 'intakeCandidateKey', 'importBatchId', 'alerts',
] as const;

export async function createPatient(data: Patient & { postalCode?: string }) {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();

        const { postalCode, ...rest } = data;
        const validatedData = patientFormSchema.parse(rest) as Patient;
        for (const key of SERVER_OWNED_FIELDS) delete (validatedData as Record<string, unknown>)[key];

        const ctx = await loadRegionContext(firestore);
        const regionFields = resolveRegionFields(
            { city: validatedData.intakeCity, postalCode, hospital: validatedData.hospital, address: validatedData.contactInfo?.address },
            ctx,
            user,
            validatedData.region
        );
        const { suggestion: _suggestion, ...regionToStore } = regionFields;

        const docRef = firestore.collection(PATIENTS_COLLECTION).doc();
        const patientData = stripUndefined({
            ...validatedData,
            ...regionToStore,
            postalPrefix: postalPrefix(postalCode) || validatedData.postalPrefix || undefined,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            createdBy: user.email,
            createdByUid: user.uid,
        } as Record<string, unknown>);

        await docRef.set(patientData);
        await logPatientAudit(user, 'patient.create', { patientIds: [docRef.id], meta: { via: 'manual' } });
        return { success: true, id: docRef.id, region: regionToStore.region, regionNeedsReview: regionToStore.regionNeedsReview };
    } catch (error) {
        console.error('Error creating patient:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to create patient' };
    }
}

export async function updatePatient(id: string, data: Partial<Patient> & { postalCode?: string }) {
    try {
        const user = await getCurrentUser();
        const existing = await assertPatientAccess(id, user);
        const firestore = getAdminFirestore();
        const { postalCode, ...rest } = data;
        const safeData: Record<string, unknown> = { ...rest };
        for (const key of SERVER_OWNED_FIELDS) delete safeData[key];
        delete safeData.regionSource;
        delete safeData.regionNeedsReview;

        const requestedRegion = typeof safeData.region === 'string' ? safeData.region : undefined;
        delete safeData.region;

        const locationChanged = postalCode !== undefined || 'intakeCity' in safeData || 'hospital' in safeData || 'contactInfo' in safeData;
        const regionChangeRequested = Boolean(requestedRegion && requestedRegion !== existing.region);
        if (regionChangeRequested && !user.isSuperAdmin) {
            return { success: false, error: 'Only an administrator can change a patient\'s region.' };
        }
        if (regionChangeRequested || (locationChanged && (existing.region === 'Unknown' || !existing.region))) {
            const ctx = await loadRegionContext(firestore);
            const merged = { ...existing, ...safeData } as Patient;
            const resolved = resolveRegionFields(
                {
                    city: merged.intakeCity,
                    postalCode: postalCode ?? merged.postalPrefix,
                    hospital: merged.hospital,
                    address: merged.contactInfo?.address,
                },
                ctx,
                user,
                regionChangeRequested ? requestedRegion : undefined
            );
            safeData.region = resolved.region;
            safeData.regionSource = resolved.regionSource ?? FieldValue.delete();
            safeData.regionNeedsReview = resolved.regionNeedsReview;
        }
        if (postalCode !== undefined) safeData.postalPrefix = postalPrefix(postalCode) || FieldValue.delete();

        const updateData = stripUndefined({
            ...safeData,
            updatedAt: FieldValue.serverTimestamp(),
            updatedBy: user.email,
        });

        await firestore.collection(PATIENTS_COLLECTION).doc(id).update(updateData);
        await logPatientAudit(user, 'patient.update', { patientIds: [id], meta: { fields: Object.keys(safeData).join(',').slice(0, 300) } });
        return { success: true };
    } catch (error) {
        console.error('Error updating patient:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to update patient' };
    }
}

export async function getPatient(id: string) {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();

        const docSnap = await firestore.collection(PATIENTS_COLLECTION).doc(id).get();
        if (!docSnap.exists) {
            return { success: false, error: 'Patient not found' };
        }

        const data = docSnap.data();
        if (!actorCanSee(user, data?.region as string | undefined)) {
            return { success: false, error: 'Patient not found' };
        }

        return {
            success: true,
            data: {
                id: docSnap.id,
                ...convertDates(data),
            } as Patient
        };
    } catch (error) {
        console.error('Error fetching patient:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to fetch patient' };
    }
}

export async function getPatients(filters?: {
    hospital?: string;
    status?: string;
    region?: string;
    pageSize?: number;
    lastDocId?: string;
}) {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();
        const pageSize = Math.min(filters?.pageSize || 50, 5000);
        const hasRegionScope = user.regionScope !== null;
        const allowedRegions = user.regionScope || [];
        const regionFilterValues = hasRegionScope ? Array.from(new Set([...allowedRegions, 'Unknown'])) : [];
        const hasLocalFilters = Boolean(filters?.hospital || filters?.status || filters?.region);
        const lastDoc = filters?.lastDocId
            ? await firestore.collection(PATIENTS_COLLECTION).doc(filters.lastDocId).get()
            : null;
        const startAfterDoc = lastDoc?.exists ? lastDoc : undefined;

        const chunkSize = hasRegionScope ? pageSize * 2 : pageSize;
        const byRegion = (p: Patient) => actorCanSee(user, p.region);
        // Track document snapshots alongside filtered results so the cursor
        // stays aligned with the last item actually returned to the caller.
        const collected: Array<{ patient: Patient; snap: QueryDocumentSnapshot }> = [];
        let cursor = startAfterDoc;
        let hasMore = false;
        let attempts = 0;
        const maxAttempts = hasRegionScope && hasLocalFilters ? 12 : 1;

        while (attempts < maxAttempts && collected.length < pageSize) {
            let query = firestore.collection(PATIENTS_COLLECTION)
                .orderBy('createdAt', 'desc')
                .limit(chunkSize);

            if (hasRegionScope && regionFilterValues.length > 0) {
                query = query.where('region', 'in', regionFilterValues) as ReturnType<typeof query.where>;
            }
            if (filters?.hospital && !hasRegionScope) {
                query = query.where('hospital', '==', filters.hospital);
            }
            if (filters?.status && !hasRegionScope) {
                query = query.where('caseStatus', '==', filters.status);
            }
            if (filters?.region && !hasRegionScope) {
                query = query.where('region', '==', filters.region);
            }
            if (cursor) {
                query = query.startAfter(cursor);
            }

            const snapshot = await query.get();
            if (snapshot.empty) {
                hasMore = false;
                break;
            }

            for (const doc of snapshot.docs) {
                const p = { id: doc.id, ...convertDates(doc.data()) } as Patient;
                if (!byRegion(p)) continue;
                if (hasLocalFilters && !matchesPatientFilters(p, filters)) continue;
                collected.push({ patient: p, snap: doc });
            }

            cursor = snapshot.docs[snapshot.docs.length - 1];
            hasMore = snapshot.docs.length === chunkSize;
            attempts += 1;

            if (!hasMore) break;
        }

        // Slice to pageSize and derive cursor from the last *returned* item
        const page = collected.slice(0, pageSize);
        const lastReturned = page[page.length - 1];
        const finalHasMore = hasMore || collected.length > pageSize;

        return {
            success: true,
            data: page.map(item => item.patient),
            lastDocId: lastReturned?.snap.id,
            hasMore: finalHasMore,
        };
    } catch (error) {
        console.error('Error fetching patients:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to fetch patients', data: [], hasMore: false };
    }
}

/**
 * Every patient the user can access, newest first. The directory, stats,
 * reports, imports and region review all work from this one list (patient
 * numbers are in the hundreds, so a full read is cheap and avoids the old
 * "only the first 50 show" paging gap).
 */
async function loadAccessiblePatients(actor: PatientActor): Promise<Patient[]> {
    const firestore = getAdminFirestore();
    let query: FirebaseFirestore.Query = firestore.collection(PATIENTS_COLLECTION);
    if (actor.regionScope !== null) {
        const values = Array.from(new Set([...actor.regionScope, 'Unknown'])).slice(0, 30);
        query = query.where('region', 'in', values);
    }
    const snapshot = await query.get();
    return snapshot.docs
        .map((doc) => ({ id: doc.id, ...convertDates(doc.data()) } as Patient))
        .filter((p) => actorCanSee(actor, p.region))
        .sort((a, b) => (b.createdAt ? new Date(b.createdAt).getTime() : 0) - (a.createdAt ? new Date(a.createdAt).getTime() : 0));
}

/** All accessible patients (directory + stats). */
export async function getAllPatients(): Promise<{ success: boolean; data: Patient[]; error?: string }> {
    try {
        const user = await getCurrentUser();
        return { success: true, data: await loadAccessiblePatients(user) };
    } catch (error) {
        console.error('Error fetching patients:', error instanceof Error ? error.message : error);
        return { success: false, data: [], error: error instanceof Error ? error.message : 'Failed to fetch patients' };
    }
}

/**
 * Interactions from the last two years for the Patients overview, reduced to
 * date, person, type and support given (no notes). Limited to the people this
 * viewer may see, so a regional coordinator's charts cover only their region.
 */
export async function getPatientActivity(): Promise<{ success: boolean; data: ActivityPoint[]; error?: string }> {
    try {
        const user = await getCurrentUser();
        const patients = await loadAccessiblePatients(user);
        const ids = new Set(patients.map(p => p.id as string));
        const since = new Date();
        since.setDate(since.getDate() - 731);
        const snap = await getAdminFirestore().collection(INTERACTIONS_COLLECTION).where('date', '>=', since).get();
        const data: ActivityPoint[] = [];
        for (const doc of snap.docs) {
            const d = convertDates(doc.data());
            if (!ids.has(d.patientId)) continue;
            const date = toDateInput(d.date);
            if (!date) continue;
            data.push({
                date,
                patientId: d.patientId,
                type: typeof d.type === 'string' ? d.type : 'other',
                supportTypes: Array.isArray(d.supportTypes) ? d.supportTypes.filter((s: unknown): s is string => typeof s === 'string') : [],
            });
        }
        return { success: true, data };
    } catch (error) {
        console.error('Error loading patient activity:', error instanceof Error ? error.message : error);
        return { success: false, data: [], error: error instanceof Error ? error.message : 'Failed to load activity' };
    }
}

// --- Interaction Actions ---

/** Keep the patient's "last interaction" pointer on the most recent dated interaction. */
async function refreshLastInteraction(firestore: Firestore, patientId: string): Promise<void> {
    const snapshot = await firestore.collection(INTERACTIONS_COLLECTION).where('patientId', '==', patientId).get();
    let latest: { date: Date; type: string; notes: string; followUpDate?: Date } | null = null;
    for (const doc of snapshot.docs) {
        const d = convertDates(doc.data());
        const date = d.date instanceof Date ? d.date : new Date(d.date);
        if (Number.isNaN(date.getTime())) continue;
        if (!latest || date > latest.date) latest = { date, type: d.type, notes: d.notes || '', followUpDate: d.followUpDate };
    }
    const update: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
    if (latest) {
        update.lastInteraction = { date: latest.date, type: latest.type, summary: latest.notes.substring(0, 100) };
        update.nextFollowUpDate = latest.followUpDate instanceof Date ? latest.followUpDate : FieldValue.delete();
    } else {
        update.lastInteraction = FieldValue.delete();
        update.nextFollowUpDate = FieldValue.delete();
    }
    await firestore.collection(PATIENTS_COLLECTION).doc(patientId).update(update);
}

export async function addInteraction(data: PatientInteraction) {
    try {
        const user = await getCurrentUser();
        // Validate and COERCE data (very important for dates in server actions)
        const validatedData = interactionSchema.parse(data);
        await assertPatientAccess(validatedData.patientId, user);
        const firestore = getAdminFirestore();

        const interactionData: Record<string, unknown> = {
            patientId: validatedData.patientId,
            date: validatedData.date,
            type: validatedData.type,
            category: validatedData.category || 'General',
            supportTypes: validatedData.supportTypes || [],
            notes: validatedData.notes,
            outcome: validatedData.outcome || '',
            createdBy: user.email,
            createdAt: FieldValue.serverTimestamp(),
        };
        if (validatedData.followUpDate) interactionData.followUpDate = validatedData.followUpDate;

        const docRef = await firestore.collection(INTERACTIONS_COLLECTION).add(interactionData);
        await refreshLastInteraction(firestore, validatedData.patientId);
        await logPatientAudit(user, 'interaction.create', { patientIds: [validatedData.patientId], meta: { interactionId: docRef.id } });

        // Purge cache for the specific patient profile
        revalidatePath(`/patients/${validatedData.patientId}`);

        return { success: true };
    } catch (error) {
        console.error('Error adding interaction:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to add interaction' };
    }
}

export async function getPatientInteractions(patientId: string) {
    try {
        const user = await getCurrentUser();
        await assertPatientAccess(patientId, user);
        const firestore = getAdminFirestore();

        // No orderBy (avoids needing a composite index); the client sorts by date.
        const snapshot = await firestore.collection(INTERACTIONS_COLLECTION)
            .where('patientId', '==', patientId)
            .get();

        const interactions = snapshot.docs.map((doc) => {
            const data = doc.data();
            return {
                id: doc.id,
                ...convertDates(data),
            } as PatientInteraction;
        });

        return { success: true, data: interactions };
    } catch (error) {
        console.error('Error fetching interactions:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to fetch interactions', data: [] };
    }
}

export async function updateInteraction(id: string, data: Partial<PatientInteraction>) {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();

        const interactionDoc = await firestore.collection(INTERACTIONS_COLLECTION).doc(id).get();
        if (!interactionDoc.exists) {
            throw new Error('Interaction not found');
        }
        const existingData = interactionDoc.data();
        const patientId = existingData?.patientId as string | undefined;
        if (!patientId) {
            throw new Error('Interaction is missing patient association');
        }
        await assertPatientAccess(patientId, user);

        // Only the editable fields, validated; the patient, author and created
        // time can never be changed through an edit.
        const parsed = interactionSchema.parse({ ...convertDates(existingData), ...data, patientId });
        const updateData: Record<string, unknown> = {
            date: parsed.date,
            type: parsed.type,
            category: parsed.category || 'General',
            supportTypes: parsed.supportTypes || [],
            notes: parsed.notes,
            outcome: parsed.outcome || '',
            followUpDate: parsed.followUpDate ?? FieldValue.delete(),
            updatedAt: FieldValue.serverTimestamp(),
            updatedBy: user.email,
        };

        await firestore.collection(INTERACTIONS_COLLECTION).doc(id).update(updateData);
        await refreshLastInteraction(firestore, patientId);
        await logPatientAudit(user, 'interaction.update', { patientIds: [patientId], meta: { interactionId: id } });
        revalidatePath(`/patients/${patientId}`);

        return { success: true };
    } catch (error) {
        console.error('Error updating interaction:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to update interaction' };
    }
}

export async function deleteInteraction(id: string, patientId: string) {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();
        const interactionDoc = await firestore.collection(INTERACTIONS_COLLECTION).doc(id).get();
        if (!interactionDoc.exists) {
            return { success: false, error: 'Interaction not found' };
        }

        const storedPatientId = interactionDoc.data()?.patientId as string | undefined;
        if (!storedPatientId) {
            return { success: false, error: 'Interaction is missing patient association' };
        }
        if (patientId && storedPatientId !== patientId) {
            return { success: false, error: 'Interaction does not belong to the specified patient' };
        }
        await assertPatientAccess(storedPatientId, user);

        await firestore.collection(INTERACTIONS_COLLECTION).doc(id).delete();
        await refreshLastInteraction(firestore, storedPatientId);
        await logPatientAudit(user, 'interaction.delete', { patientIds: [storedPatientId], meta: { interactionId: id } });

        revalidatePath(`/patients/${storedPatientId}`);
        return { success: true };
    } catch (error) {
        console.error('Error deleting interaction:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to delete interaction' };
    }
}

// --- Document Actions ---

const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;
const ALLOWED_DOCUMENT_TYPES = new Set([
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/heic',
    'image/webp',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
/** How long a document link works once someone opens it. */
const DOCUMENT_LINK_MINUTES = 15;

export async function uploadDocument(formData: FormData) {
    try {
        const user = await getCurrentUser();
        const patientId = formData.get('patientId') as string;
        if (!patientId) {
            return { success: false, error: 'Missing required fields' };
        }
        await assertPatientAccess(patientId, user);
        const firestore = getAdminFirestore();
        const bucket = getAdminStorage().bucket();

        const file = formData.get('file') as File;
        const type = formData.get('type') as PatientDocument['type'];
        const name = formData.get('name') as string;

        if (!file || !type) {
            return { success: false, error: 'Missing required fields' };
        }
        if (file.size > MAX_DOCUMENT_BYTES) {
            return { success: false, error: 'File is too large (15 MB maximum).' };
        }
        if (file.type && !ALLOWED_DOCUMENT_TYPES.has(file.type)) {
            return { success: false, error: 'Please upload a PDF, Word document or image.' };
        }

        const safeName = file.name.replace(/[^\w.\- ]+/g, '_').slice(0, 120);
        const filePath = `patient-documents/${patientId}/${Date.now()}-${safeName}`;
        const fileRef = bucket.file(filePath);

        const buffer = Buffer.from(await file.arrayBuffer());
        await fileRef.save(buffer, { metadata: { contentType: file.type || 'application/octet-stream' } });

        // No link is stored: a short-lived one is created each time someone opens the file.
        const docRef = await firestore.collection(DOCUMENTS_COLLECTION).add({
            patientId,
            type,
            path: filePath,
            fileName: name || file.name,
            uploadedAt: FieldValue.serverTimestamp(),
            uploadedBy: user.email,
        });
        await logPatientAudit(user, 'document.upload', { patientIds: [patientId], meta: { documentId: docRef.id } });

        return { success: true };
    } catch (error) {
        console.error('Error uploading document:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to upload document' };
    }
}

export async function getPatientDocuments(patientId: string) {
    try {
        const user = await getCurrentUser();
        await assertPatientAccess(patientId, user);
        const firestore = getAdminFirestore();

        const snapshot = await firestore.collection(DOCUMENTS_COLLECTION)
            .where('patientId', '==', patientId)
            .get();

        const documents = snapshot.docs
            .map((doc) => {
                // Never send stored links to the browser (older records kept long-lived ones).
                const { url: _url, ...data } = doc.data();
                return { id: doc.id, ...convertDates(data), url: '' } as PatientDocument;
            })
            .sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
        return { success: true, data: documents };
    } catch (error) {
        console.error('Error fetching documents:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to fetch documents', data: [] };
    }
}

/**
 * A link to open one document, valid for 15 minutes. Created on demand for a
 * user who can access the patient, and logged.
 */
export async function getDocumentLink(docId: string): Promise<{ success: true; url: string } | { success: false; error: string }> {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();
        const snap = await firestore.collection(DOCUMENTS_COLLECTION).doc(docId).get();
        if (!snap.exists) return { success: false, error: 'Document not found' };
        const data = snap.data() || {};
        const patientId = data.patientId as string | undefined;
        if (!patientId) return { success: false, error: 'Document not found' };
        await assertPatientAccess(patientId, user);

        const path = (data.path as string | undefined) || '';
        let url = '';
        if (path && !path.startsWith('submission-ref:')) {
            const [signed] = await getAdminStorage().bucket().file(path).getSignedUrl({
                version: 'v4',
                action: 'read',
                expires: Date.now() + DOCUMENT_LINK_MINUTES * 60 * 1000,
            });
            url = signed;
        } else if (typeof data.url === 'string') {
            // Legacy reference to an intake upload that was never copied.
            url = data.url;
        }
        if (!url) return { success: false, error: 'This file is no longer available' };
        await logPatientAudit(user, 'document.open', { patientIds: [patientId], meta: { documentId: docId } });
        return { success: true, url };
    } catch (error) {
        console.error('Error creating document link:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Could not open document' };
    }
}

export async function deleteDocument(patientId: string, docId: string, path: string) {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();
        const bucket = getAdminStorage().bucket();
        const docSnap = await firestore.collection(DOCUMENTS_COLLECTION).doc(docId).get();
        if (!docSnap.exists) {
            return { success: false, error: 'Document not found' };
        }

        const docData = docSnap.data();
        const storedPatientId = docData?.patientId as string | undefined;
        const storedPath = docData?.path as string | undefined;
        if (!storedPatientId || !storedPath) {
            return { success: false, error: 'Document record is invalid' };
        }
        if (patientId && storedPatientId !== patientId) {
            return { success: false, error: 'Document does not belong to the specified patient' };
        }
        if (path && storedPath !== path) {
            return { success: false, error: 'Document path mismatch' };
        }
        await assertPatientAccess(storedPatientId, user);

        if (storedPath.startsWith('patient-documents/')) {
            try {
                await bucket.file(storedPath).delete();
            } catch {
                console.warn('Patient document file was already removed from storage');
            }
        }

        await firestore.collection(DOCUMENTS_COLLECTION).doc(docId).delete();
        await logPatientAudit(user, 'document.delete', { patientIds: [storedPatientId], meta: { documentId: docId } });

        return { success: true };
    } catch (error) {
        console.error('Error deleting document:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to delete document' };
    }
}

/**
 * Delete a record and everything attached to it: interactions, documents and
 * their files, and links from related records. Consent intake locks are
 * released so the person's consent can be converted again if needed.
 */
async function deletePatientCascade(firestore: Firestore, id: string): Promise<void> {
    const bucket = getAdminStorage().bucket();
    const patientSnap = await firestore.collection(PATIENTS_COLLECTION).doc(id).get();
    const patient = patientSnap.data() || {};

    const [interactions, documents, locks, formRequests] = await Promise.all([
        firestore.collection(INTERACTIONS_COLLECTION).where('patientId', '==', id).get(),
        firestore.collection(DOCUMENTS_COLLECTION).where('patientId', '==', id).get(),
        firestore.collection(INTAKE_CONVERSIONS_COLLECTION).where('patientId', '==', id).get(),
        firestore.collection(FORM_REQUESTS_COLLECTION).where('patientId', '==', id).get(),
    ]);

    for (const doc of documents.docs) {
        const path = doc.data().path as string | undefined;
        if (path && path.startsWith('patient-documents/')) {
            await bucket.file(path).delete().catch(() => undefined);
        }
    }

    const refs = [
        ...interactions.docs.map(d => d.ref),
        ...documents.docs.map(d => d.ref),
        ...locks.docs.map(d => d.ref),
        ...formRequests.docs.map(d => d.ref),
        firestore.collection(PATIENTS_COLLECTION).doc(id),
    ];
    for (let i = 0; i < refs.length; i += 400) {
        const batch = firestore.batch();
        refs.slice(i, i + 400).forEach(ref => batch.delete(ref));
        await batch.commit();
    }

    // Remove this record from the relationship lists of the people it was linked to.
    const related = Array.isArray(patient.relationships) ? (patient.relationships as PatientRelationship[]) : [];
    for (const rel of related) {
        const ref = firestore.collection(PATIENTS_COLLECTION).doc(rel.patientId);
        await firestore.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            if (!snap.exists) return;
            const list = ((snap.data()?.relationships || []) as PatientRelationship[]).filter(r => r.patientId !== id);
            tx.update(ref, { relationships: list, updatedAt: FieldValue.serverTimestamp() });
        }).catch(() => undefined);
    }
}

export async function deletePatient(id: string) {
    try {
        const user = await getCurrentUser();
        await assertPatientAccess(id, user);
        const firestore = getAdminFirestore();
        await deletePatientCascade(firestore, id);
        await logPatientAudit(user, 'patient.delete', { patientIds: [id] });
        revalidatePath('/patients');
        return { success: true };
    } catch (error) {
        console.error('Error deleting patient:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to delete patient' };
    }
}

export async function searchPatients(searchTerm: string) {
    try {
        const user = await getCurrentUser();
        const patients = await loadAccessiblePatients(user);
        const searchLower = searchTerm.toLowerCase();
        const filtered = patients.filter(p =>
            p.fullName.toLowerCase().includes(searchLower) ||
            (p.hospital?.toLowerCase() ?? '').includes(searchLower) ||
            (p.mrn?.toLowerCase() ?? '').includes(searchLower)
        );
        return { success: true, data: filtered };
    } catch (error) {
        console.error('Error searching patients:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to search patients', data: [] };
    }
}

// --- Bulk Actions ---

/** Fields that can be changed for many records at once. */
const BULK_EDITABLE_FIELDS = ['caseStatus', 'consentStatus', 'hospital', 'clinicType', 'preferredCommunication'] as const;

export async function bulkUpdatePatients(patientIds: string[], updates: Partial<Patient>) {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();

        const allowedIds = await filterToAccessiblePatientIds(firestore, patientIds, user);
        if (allowedIds.length === 0) {
            return { success: true, count: 0 };
        }

        const picked: Record<string, unknown> = {};
        for (const key of BULK_EDITABLE_FIELDS) {
            if (updates[key] !== undefined) picked[key] = updates[key];
        }
        // Validate the picked values against the patient schema.
        const parsed = patientSchema.pick({ caseStatus: true, consentStatus: true, hospital: true, clinicType: true, preferredCommunication: true })
            .partial()
            .parse(picked);
        if (Object.keys(parsed).length === 0) return { success: true, count: 0 };

        const updateData = { ...parsed, updatedAt: FieldValue.serverTimestamp(), updatedBy: user.email };
        for (let i = 0; i < allowedIds.length; i += 400) {
            const batch = firestore.batch();
            allowedIds.slice(i, i + 400).forEach(id => batch.update(firestore.collection(PATIENTS_COLLECTION).doc(id), updateData));
            await batch.commit();
        }
        await logPatientAudit(user, 'patient.update', { patientIds: allowedIds, meta: { bulk: true, fields: Object.keys(parsed).join(',') } });
        return { success: true, count: allowedIds.length };
    } catch (error) {
        console.error('Error bulk updating patients:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to bulk update patients' };
    }
}

export async function bulkDeletePatients(patientIds: string[]) {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();

        const allowedIds = await filterToAccessiblePatientIds(firestore, patientIds, user);
        for (const id of allowedIds) {
            await deletePatientCascade(firestore, id);
        }
        if (allowedIds.length) await logPatientAudit(user, 'patient.delete', { patientIds: allowedIds, meta: { bulk: true } });
        revalidatePath('/patients');
        return { success: true, count: allowedIds.length };
    } catch (error) {
        console.error('Error bulk deleting patients:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to bulk delete patients' };
    }
}

// --- Consent Candidate Actions ---

export interface ConsentIndividual {
    /** 1, 2 or 3: which "Individual" block on the consent form. */
    index: number;
    fullName: string;
    /** YYYY-MM-DD as entered on the form. */
    dateOfBirth?: string;
    /** True when this looks like the person who filled in the form. */
    isRespondent: boolean;
}

export interface ConsentCandidate {
    id: string;
    surveyId: string;
    submissionId: string;
    /** The person who filled in the form. */
    fullName: string;
    email: string;
    phone: string;
    address: string;
    city: string;
    postalPrefix?: string;
    region: Patient['region'];
    regionSuggestion: RegionSuggestion;
    primaryHospital: string;
    signatureDate?: string;
    submittedAt: Date;
    candidateKey: string;
    /** Answers to "Your connection to sickle cell disease". */
    scdConnection: string[];
    respondentHasScd: boolean;
    /** People named on the form as living with SCD (Individual 1-3). */
    individuals: ConsentIndividual[];
    /** First file upload if any (for consent form) */
    consentFile?: { url: string; path: string; name: string };
}

function isConsentLikeSubmission(sub: any): boolean {
    return !!(sub.digitalSignature || sub.ageConfirmation || sub.scdConnection || sub.primaryHospital);
}

function extractHospitalLabel(value: unknown): string {
    if (value == null) return '';
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'object' && value !== null && 'selection' in value) {
        const obj = value as { selection?: string; other?: string };
        if (obj.selection === 'other' && obj.other) return obj.other.trim();
        if (obj.selection) {
            const found = ontarioHospitals.find(h => h.value === obj.selection);
            return found ? found.label : obj.selection;
        }
    }
    return '';
}

function computeCandidateKey(sub: any): string {
    const first = (sub.firstName || sub.first_name || '').toString().trim().toLowerCase();
    const last = (sub.lastName || sub.last_name || '').toString().trim().toLowerCase();
    const name = `${first} ${last}`.trim() || 'unknown';
    const dob = sub.individual1DOB || sub.individual2DOB || sub.individual3DOB;
    if (dob) {
        const d = typeof dob === 'string' ? dob : (dob instanceof Date ? dob.toISOString().slice(0, 10) : '');
        return `${name}::${d}`;
    }
    const email = (sub.email || '').toString().trim().toLowerCase();
    return email ? `${name}::${email}` : `${name}::${sub.id}`;
}

function hashDocKey(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

function createEmptySupportCounts(): ProgramReportSupportCounts {
    return {
        advocacySupport: 0,
        infoAboutScagoServices: 0,
        referralToCommunityConnections: 0,
        psychosocialSupport: 0,
        employmentSupport: 0,
        immigrationOrLegalSupport: 0,
        connectionToFinancialSupportsBenefits: 0,
        socialPrescribingBasicNeeds: 0,
        other: 0,
    };
}

function getReportRange(month: number, year: number): { start: Date; end: Date; label: string } {
    const start = new Date(year, month - 1, 1, 0, 0, 0, 0);
    const end = new Date(year, month, 1, 0, 0, 0, 0);
    const label = `${start.toLocaleString('default', { month: 'long' })} ${year}`;
    return { start, end, label };
}

function isDateInRange(value: unknown, start: Date, end: Date): boolean {
    if (!value) return false;
    const date = value instanceof Date ? value : new Date(value as any);
    const time = date.getTime();
    if (Number.isNaN(time)) return false;
    return time >= start.getTime() && time < end.getTime();
}

function isAdultPatient(patient: Patient, referenceDate: Date): boolean {
    if (patient.dateOfBirth) {
        const dob = new Date(patient.dateOfBirth);
        if (!Number.isNaN(dob.getTime())) {
            const years = (referenceDate.getTime() - dob.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
            return years >= 18;
        }
    }
    return patient.clinicType === 'adult';
}

function normalizeSupportType(type: string): keyof ProgramReportSupportCounts {
    const normalized = type.toLowerCase().trim();
    if (normalized.includes('advocacy')) return 'advocacySupport';
    if (normalized.includes('info about scago')) return 'infoAboutScagoServices';
    if (normalized.includes('community connection') || normalized.includes('community referral')) return 'referralToCommunityConnections';
    if (normalized.includes('psychosocial')) return 'psychosocialSupport';
    if (normalized.includes('employment')) return 'employmentSupport';
    if (normalized.includes('immigration') || normalized.includes('legal')) return 'immigrationOrLegalSupport';
    if (normalized.includes('financial supports') || normalized.includes('financial support') || normalized.includes('benefits')) return 'connectionToFinancialSupportsBenefits';
    if (normalized.includes('social prescribing')) return 'socialPrescribingBasicNeeds';
    return 'other';
}

function incrementSupportCounts(
    target: ProgramReportSupportCounts,
    supportTypes: string[] | undefined
): void {
    for (const supportType of supportTypes || []) {
        target[normalizeSupportType(supportType)] += 1;
    }
}

function classifyInteraction(interaction: PatientInteraction): {
    isEr: boolean;
    isAdmission: boolean;
    isRoutine: boolean;
    isAfterDischarge: boolean;
} {
    const type = (interaction.type || '').toLowerCase();
    const category = (interaction.category || '').toLowerCase();
    const notes = (interaction.notes || '').toLowerCase();
    const outcome = (interaction.outcome || '').toLowerCase();

    const isEr =
        type === 'er_visit' ||
        category.includes('er') ||
        category.includes('ed') ||
        category.includes('emergency');
    const isAdmission =
        type === 'inpatient_support' ||
        type === 'admission_support' ||
        category.includes('inpatient') ||
        category.includes('admission');
    const isRoutine =
        type === 'routine_clinic_visit' ||
        category.includes('routine') ||
        category.includes('hemoglobinopathy clinic');
    const isAfterDischarge =
        type === 'follow_up' ||
        category.includes('discharge') ||
        notes.includes('discharge') ||
        outcome.includes('discharge');

    return { isEr, isAdmission, isRoutine, isAfterDischarge };
}

async function fetchInteractionsForPatientIds(
    firestore: Firestore,
    patientIds: string[]
): Promise<PatientInteraction[]> {
    if (patientIds.length === 0) return [];
    const unique = Array.from(new Set(patientIds));
    const batchSize = 10; // Firestore "in" clause limit
    const interactions: PatientInteraction[] = [];

    for (let i = 0; i < unique.length; i += batchSize) {
        const idsBatch = unique.slice(i, i + batchSize);
        try {
            const snapshot = await firestore
                .collection(INTERACTIONS_COLLECTION)
                .where('patientId', 'in', idsBatch)
                .get();
            interactions.push(
                ...snapshot.docs.map((doc) => ({ id: doc.id, ...convertDates(doc.data()) } as PatientInteraction))
            );
        } catch (error) {
            // Fallback path when "in" query limitations or index constraints occur.
            for (const patientId of idsBatch) {
                const snapshot = await firestore
                    .collection(INTERACTIONS_COLLECTION)
                    .where('patientId', '==', patientId)
                    .get();
                interactions.push(
                    ...snapshot.docs.map((doc) => ({ id: doc.id, ...convertDates(doc.data()) } as PatientInteraction))
                );
            }
        }
    }

    return interactions;
}

async function getRegionMappingsForResolution(firestore: Firestore): Promise<CityToRegionMap> {
    try {
        const regions = await getRegions();
        const validRegions = new Set<string>(regions.filter((r) => r !== 'Unknown'));
        const snap = await firestore.collection('config').doc(REGION_MAPPINGS_DOC).get();
        if (!snap.exists) return { ...DEFAULT_CITY_TO_REGION };
        const rawMappings = (snap.data() as any)?.mappings || {};
        const normalizedEntries = Object.entries(rawMappings).flatMap(([rawCity, rawRegion]) => {
            const city = rawCity.toString().trim().toLowerCase();
            const region = (typeof rawRegion === 'string' ? rawRegion : '').trim();
            if (!city || city === 'other') return [];
            if (!validRegions.has(region)) return [];
            return [[city, region] as const];
        });
        const sanitized = Object.fromEntries(normalizedEntries) as CityToRegionMap;
        return Object.keys(sanitized).length > 0 ? sanitized : { ...DEFAULT_CITY_TO_REGION };
    } catch {
        return { ...DEFAULT_CITY_TO_REGION };
    }
}

function extractConsentFile(sub: any): { url: string; path: string; name: string } | undefined {
    for (const fieldKey of Object.keys(sub || {})) {
        const val = sub[fieldKey];
        if (Array.isArray(val) && val.length > 0 && val[0]?.url) {
            return { url: val[0].url, path: val[0].path || '', name: val[0].name || 'consent' };
        }
    }
    return undefined;
}

function formDate(value: unknown): string | undefined {
    if (!value) return undefined;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : undefined;
    }
    const date = value instanceof Date ? value : (value as { toDate?: () => Date })?.toDate?.();
    return date && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : undefined;
}

function buildConsentCandidateFromSubmission(sub: any, ctx: RegionContext): ConsentCandidate {
    const key = computeCandidateKey(sub);
    const firstName = (sub.firstName || sub.first_name || '').toString().trim();
    const lastName = (sub.lastName || sub.last_name || '').toString().trim();
    const fullName = normalizeName(`${firstName} ${lastName}`) || 'Unknown';
    const city = normalizeCityValue(sub.city);
    const cityDisplay = typeof sub.city === 'object' && sub.city?.selection
        ? (ontarioCities.find(c => c.value === sub.city.selection)?.label || (sub.city.selection === 'other' && sub.city.other ? sub.city.other : sub.city.selection))
        : (typeof sub.city === 'string' ? sub.city : '');
    const postalCode = (sub.postalCode || '').toString();
    const hospital = extractHospitalLabel(sub.primaryHospital);
    const street = (sub.streetAddress || '').toString().trim();
    const address = [street, cityDisplay, postalCode.toUpperCase().trim()].filter(Boolean).join(', ');
    const regionSuggestion = suggestRegion({ city: sub.city, postalCode, hospital, address: street }, ctx);
    const sigDate = sub.signatureDate;
    const submittedAt = sub.submittedAt instanceof Date ? sub.submittedAt : (sub.submittedAt?.toDate?.() || new Date(sub.submittedAt));
    const scdConnection: string[] = Array.isArray(sub.scdConnection)
        ? sub.scdConnection.map(String)
        : typeof sub.scdConnection === 'string' && sub.scdConnection ? [sub.scdConnection] : [];
    const respondentHasScd = scdConnection.includes('i-have-scd');

    const individuals: ConsentIndividual[] = [1, 2, 3]
        .map((index) => {
            const name = normalizeName((sub[`individual${index}Name`] || '').toString());
            const dateOfBirth = formDate(sub[`individual${index}DOB`]);
            if (!name && !dateOfBirth) return null;
            const individual: ConsentIndividual = {
                index,
                fullName: name,
                dateOfBirth,
                isRespondent: Boolean(name) && nameSimilarity(name, fullName) >= 0.85,
            };
            return individual;
        })
        .filter((x): x is ConsentIndividual => x !== null);
    // Only one individual can be the respondent.
    let respondentSeen = false;
    for (const ind of individuals) {
        if (ind.isRespondent && !respondentSeen) respondentSeen = true;
        else ind.isRespondent = false;
    }

    return {
        id: sub.id,
        surveyId: sub.surveyId || '',
        submissionId: sub.id,
        fullName,
        email: (sub.email || '').toString().trim(),
        phone: (sub.phone || '').toString().trim(),
        address,
        city: cityDisplay || city || '',
        postalPrefix: postalPrefix(postalCode) || undefined,
        region: regionSuggestion.confidence === 'certain' ? regionSuggestion.region : 'Unknown',
        regionSuggestion,
        primaryHospital: hospital,
        signatureDate: typeof sigDate === 'string' ? sigDate : (sigDate instanceof Date ? sigDate.toISOString().slice(0, 10) : undefined),
        submittedAt,
        candidateKey: key,
        scdConnection,
        respondentHasScd,
        individuals,
        consentFile: extractConsentFile(sub),
    };
}

/**
 * Whether the current user would lose sight of a patient moved to `newRegion`
 * (shown as a confirmation before saving).
 */
export async function checkRegionChangeWarning(newRegion: string): Promise<{ wouldLoseAccess: boolean }> {
    try {
        const user = await getCurrentUser();
        return { wouldLoseAccess: !actorCanSee(user, newRegion) };
    } catch {
        return { wouldLoseAccess: false };
    }
}

export async function getConsentCandidates(): Promise<{ success: boolean; data?: ConsentCandidate[]; error?: string }> {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();

        const allSubmissions = await fetchAllSubmissionsAdmin();
        const ctx = await loadRegionContext(firestore);
        const consentSubs = allSubmissions.filter(s => isConsentLikeSubmission(s));

        const convertedKeys = new Set<string>();
        const convertedIds = new Set<string>();
        const patientsSnap = await firestore.collection(PATIENTS_COLLECTION).select('intakeCandidateKey', 'sourceSubmissionId').get();
        patientsSnap.docs.forEach(d => {
            const data = d.data();
            if (data.intakeCandidateKey) convertedKeys.add(data.intakeCandidateKey);
            if (data.sourceSubmissionId) convertedIds.add(data.sourceSubmissionId);
        });

        const keyToBest = new Map<string, ConsentCandidate>();
        for (const sub of consentSubs) {
            const key = computeCandidateKey(sub);
            if (convertedKeys.has(key) || convertedIds.has(sub.id)) continue;
            const candidate = buildConsentCandidateFromSubmission(sub, ctx);
            // Unresolved regions stay visible to everyone so they can be picked up.
            if (!actorCanSee(user, candidate.region)) continue;
            const existing = keyToBest.get(key);
            if (!existing || candidate.submittedAt >= existing.submittedAt) {
                keyToBest.set(key, candidate);
            }
        }

        const data = Array.from(keyToBest.values()).sort((a, b) => b.submittedAt.getTime() - a.submittedAt.getTime());
        return { success: true, data };
    } catch (error) {
        console.error('Error fetching consent candidates:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to fetch candidates', data: [] };
    }
}

/** One person to create from a consent submission. */
export interface ConsentPlanPerson {
    /** 'respondent' or 'individual1'..'individual3'. */
    source: string;
    fullName: string;
    dateOfBirth?: string;
    recordType: 'patient' | 'caregiver';
}

export interface ConsentPlan {
    people: ConsentPlanPerson[];
    /** How a caregiver relates to the patients created with them (e.g. parent). */
    carerRelationship: RelationshipType;
    /** Shared details applied to the patients (hospital, diagnosis, notes...). */
    details: Partial<Patient>;
}

/**
 * Create the people on one consent form in a single step: the patient(s) we
 * support plus, when a parent/guardian filled it in for a child, a lightweight
 * caregiver record linked to each child. Region comes from the form; nothing
 * is created twice (the consent is locked once converted).
 */
export async function createFromConsent(
    candidate: Pick<ConsentCandidate, 'surveyId' | 'submissionId' | 'candidateKey'>,
    plan: ConsentPlan
): Promise<{ success: true; ids: string[]; primaryId: string; regionNeedsReview: boolean } | { success: false; error: string }> {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();
        const submissionRef = firestore
            .collection('surveys')
            .doc(candidate.surveyId)
            .collection('submissions')
            .doc(candidate.submissionId);
        const submissionSnap = await submissionRef.get();
        if (!submissionSnap.exists) {
            return { success: false, error: 'Intake submission not found. Please refresh and try again.' };
        }
        const canonicalSubmission: Record<string, any> = { id: submissionSnap.id, surveyId: candidate.surveyId, ...submissionSnap.data() };
        if (!isConsentLikeSubmission(canonicalSubmission)) {
            return { success: false, error: 'Selected submission is not a valid consent/intake entry' };
        }
        const ctx = await loadRegionContext(firestore);
        const canonical = buildConsentCandidateFromSubmission(canonicalSubmission, ctx);
        if (candidate.candidateKey && candidate.candidateKey !== canonical.candidateKey) {
            return { success: false, error: 'Intake data changed. Please refresh the intake list and try again.' };
        }

        const people = (plan.people || []).filter(p => p.fullName && p.fullName.trim());
        if (people.length === 0) return { success: false, error: 'Choose at least one person to add.' };
        if (!people.some(p => p.recordType === 'patient')) {
            return { success: false, error: 'At least one person must be the patient we are supporting.' };
        }
        if (!RELATIONSHIP_TYPES.includes(plan.carerRelationship)) {
            return { success: false, error: 'Invalid relationship' };
        }

        // Region: from the form; a super-admin may override.
        const regionFields = resolveRegionFields(
            { city: canonicalSubmission.city, postalCode: (canonicalSubmission as any).postalCode, hospital: canonical.primaryHospital, address: (canonicalSubmission as any).streetAddress },
            ctx,
            user,
            plan.details?.region
        );
        const { suggestion: _s, ...region } = regionFields;

        const details = { ...(plan.details || {}) } as Record<string, unknown>;
        for (const key of SERVER_OWNED_FIELDS) delete details[key];
        delete details.region;
        delete details.regionSource;
        delete details.regionNeedsReview;
        delete details.recordType;
        delete details.fullName;
        delete details.dateOfBirth;

        const hospital = (details.hospital as string) || canonical.primaryHospital || 'To be confirmed';
        const consentDate = canonical.signatureDate ? new Date(canonical.signatureDate) : new Date();
        const respondentContact = { email: canonical.email, phone: canonical.phone, address: canonical.address };
        const caregivers = people.filter(p => p.recordType === 'caregiver');
        const primaryCarer = caregivers[0];

        type Draft = { ref: FirebaseFirestore.DocumentReference; person: ConsentPlanPerson; data: Record<string, unknown> };
        const drafts: Draft[] = people.map((person) => {
            const isRespondent = person.source === 'respondent';
            const isCaregiver = person.recordType === 'caregiver';
            const dob = person.dateOfBirth ? new Date(`${person.dateOfBirth}T12:00:00`) : undefined;
            const base = isCaregiver
                ? {
                    recordType: 'caregiver',
                    fullName: normalizeName(person.fullName),
                    hospital,
                    contactInfo: isRespondent ? respondentContact : { email: '', phone: '', address: canonical.address },
                    preferredCommunication: (details.preferredCommunication as string) || 'email',
                    consentStatus: 'on_file',
                    consentDate,
                    caseStatus: 'active',
                }
                : {
                    ...details,
                    recordType: 'patient',
                    fullName: normalizeName(person.fullName),
                    dateOfBirth: dob,
                    hospital,
                    diagnosis: (details.diagnosis as string) || 'Sickle Cell Disease',
                    // A child's contact is their parent's; an adult patient filling in their own form keeps theirs.
                    contactInfo: isRespondent || !primaryCarer
                        ? respondentContact
                        : { email: '', phone: '', address: canonical.address },
                    guardianContact: !isRespondent && primaryCarer
                        ? {
                            name: normalizeName(primaryCarer.fullName),
                            relation: relationshipLabel(plan.carerRelationship),
                            contactInfo: { email: canonical.email, phone: canonical.phone },
                            isAdult: false,
                        }
                        : undefined,
                    preferredCommunication: (details.preferredCommunication as string) || 'email',
                    consentStatus: 'on_file',
                    consentDate,
                    caseStatus: (details.caseStatus as string) || 'active',
                };
            const validated = patientSchema.parse({ ...base, region: region.region });
            if (!isCaregiver && (!validated.dateOfBirth || Number.isNaN(new Date(validated.dateOfBirth).getTime()))) {
                // Not invented: left empty and shown as "DOB missing" until someone confirms it.
                delete (validated as Record<string, unknown>).dateOfBirth;
            }
            return {
                ref: firestore.collection(PATIENTS_COLLECTION).doc(),
                person,
                data: stripUndefined({
                    ...validated,
                    ...region,
                    postalPrefix: canonical.postalPrefix,
                    intakeCity: canonical.city || undefined,
                    sourceSubmissionId: canonical.submissionId,
                    sourceSurveyId: canonical.surveyId,
                    createdAt: FieldValue.serverTimestamp(),
                    updatedAt: FieldValue.serverTimestamp(),
                    createdBy: user.email,
                    createdByUid: user.uid,
                } as Record<string, unknown>),
            };
        });

        // The first patient carries the intake key (used to hide converted consents).
        const primary = drafts.find(d => d.person.recordType === 'patient') as Draft;
        primary.data.intakeCandidateKey = canonical.candidateKey;

        // Links: each caregiver <-> each patient; patients created together are siblings.
        const patientDrafts = drafts.filter(d => d.person.recordType === 'patient');
        const relationships = new Map<string, PatientRelationship[]>(drafts.map(d => [d.ref.id, []]));
        for (const carer of drafts.filter(d => d.person.recordType === 'caregiver')) {
            for (const pd of patientDrafts) {
                relationships.set(carer.ref.id, upsertRelationship(relationships.get(carer.ref.id), pd.ref.id, INVERSE_RELATIONSHIP[plan.carerRelationship]));
                relationships.set(pd.ref.id, upsertRelationship(relationships.get(pd.ref.id), carer.ref.id, plan.carerRelationship));
            }
        }
        if (patientDrafts.length > 1 && caregivers.length > 0) {
            for (const a of patientDrafts) for (const b of patientDrafts) {
                if (a !== b) relationships.set(a.ref.id, upsertRelationship(relationships.get(a.ref.id), b.ref.id, 'sibling'));
            }
        }
        drafts.forEach(d => {
            const rels = relationships.get(d.ref.id) || [];
            if (rels.length) d.data.relationships = rels;
        });

        const intakeKeyLockRef = firestore.collection(INTAKE_CONVERSIONS_COLLECTION).doc(`key_${hashDocKey(canonical.candidateKey)}`);
        const intakeSubmissionLockRef = firestore.collection(INTAKE_CONVERSIONS_COLLECTION).doc(`submission_${hashDocKey(canonical.submissionId)}`);

        await firestore.runTransaction(async (tx) => {
            const [keyLockSnap, submissionLockSnap] = await Promise.all([tx.get(intakeKeyLockRef), tx.get(intakeSubmissionLockRef)]);
            if (keyLockSnap.exists || submissionLockSnap.exists) {
                throw new Error('This intake has already been converted to a patient');
            }
            const [patientsWithKey, patientsWithSubmissionId] = await Promise.all([
                tx.get(firestore.collection(PATIENTS_COLLECTION).where('intakeCandidateKey', '==', canonical.candidateKey).limit(1)),
                tx.get(firestore.collection(PATIENTS_COLLECTION).where('sourceSubmissionId', '==', canonical.submissionId).limit(1)),
            ]);
            if (!patientsWithKey.empty || !patientsWithSubmissionId.empty) {
                throw new Error('This intake has already been converted to a patient');
            }
            drafts.forEach(d => tx.set(d.ref, d.data));
            const lock = {
                candidateKey: canonical.candidateKey,
                submissionId: canonical.submissionId,
                patientId: primary.ref.id,
                patientIds: drafts.map(d => d.ref.id),
                createdAt: FieldValue.serverTimestamp(),
                createdBy: user.email,
            };
            tx.set(intakeKeyLockRef, { lockType: 'candidateKey', ...lock });
            tx.set(intakeSubmissionLockRef, { lockType: 'submissionId', ...lock });
        });

        // Attach the consent to the first patient (the record we log support against).
        await attachConsentDocument(firestore, primary.ref.id, canonical, submissionSnap.data() || {}, user.email);

        await logPatientAudit(user, 'patient.create', {
            patientIds: drafts.map(d => d.ref.id),
            meta: { via: 'consent', regionNeedsReview: Boolean(region.regionNeedsReview) },
        });
        revalidatePath('/patients');
        revalidatePath('/patients/new');
        return { success: true, ids: drafts.map(d => d.ref.id), primaryId: primary.ref.id, regionNeedsReview: Boolean(region.regionNeedsReview) };
    } catch (error) {
        console.error('Error creating patients from consent:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to create patient' };
    }
}

/** Copy (or generate) the signed consent as a document on the patient's profile. Best effort. */
async function attachConsentDocument(
    firestore: Firestore,
    patientId: string,
    candidate: ConsentCandidate,
    submissionData: Record<string, unknown>,
    uploadedBy: string
): Promise<void> {
    const bucket = getAdminStorage().bucket();
    try {
        if (candidate.consentFile?.url) {
            const srcPath = candidate.consentFile.path;
            const fileName = candidate.consentFile.name || 'consent-form';
            if (srcPath) {
                const [buf] = await bucket.file(srcPath).download();
                const destPath = `patient-documents/${patientId}/${Date.now()}-${fileName.replace(/[^\w.\- ]+/g, '_')}`;
                await bucket.file(destPath).save(buf, { metadata: { contentType: 'application/pdf' } });
                await firestore.collection(DOCUMENTS_COLLECTION).add({
                    patientId, type: 'consent_form', path: destPath, fileName,
                    uploadedAt: FieldValue.serverTimestamp(), uploadedBy,
                });
            } else {
                await firestore.collection(DOCUMENTS_COLLECTION).add({
                    patientId, type: 'consent_form', url: candidate.consentFile.url,
                    path: `submission-ref:${candidate.surveyId}/${candidate.submissionId}`, fileName,
                    uploadedAt: FieldValue.serverTimestamp(), uploadedBy,
                });
            }
            return;
        }
        const pdf = await import('@/lib/pdf-generator');
        const surveysSnap = await firestore.collection('surveys').doc(candidate.surveyId).get();
        const surveyData = surveysSnap.exists ? surveysSnap.data() : null;
        const labels = surveyData ? await pdf.extractFieldLabels(surveyData) : {};
        const order = surveyData
            ? await pdf.extractFieldOrder(surveyData)
            : Object.keys(submissionData).filter(k => !['submittedAt', 'surveyId', 'sessionId'].includes(k));
        const orderedData: Record<string, any> = {};
        for (const k of order) if (submissionData[k] !== undefined) orderedData[k] = submissionData[k];
        for (const [k, v] of Object.entries(submissionData)) if (!(k in orderedData)) orderedData[k] = v;
        const pdfBuf = await pdf.generateSubmissionPdf({
            title: `Consent - ${candidate.fullName}`,
            surveyId: candidate.surveyId,
            submittedAt: candidate.submittedAt,
            data: orderedData,
            fieldLabels: labels,
        });
        if (pdfBuf) {
            const destPath = `patient-documents/${patientId}/${Date.now()}-consent.pdf`;
            await bucket.file(destPath).save(Buffer.from(pdfBuf), { metadata: { contentType: 'application/pdf' } });
            await firestore.collection(DOCUMENTS_COLLECTION).add({
                patientId, type: 'consent_form', path: destPath, fileName: 'consent-form.pdf',
                uploadedAt: FieldValue.serverTimestamp(), uploadedBy,
            });
        }
    } catch (error) {
        console.warn('Could not attach consent document:', error instanceof Error ? error.message : error);
    }
}

// --- Export Actions ---

export async function collateProgramReport(input: CollateProgramReportInput): Promise<{ success: boolean; data?: ProgramReportData; error?: string }> {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();

        if (!input.month || !input.year || input.month < 1 || input.month > 12) {
            return { success: false, error: 'Invalid reporting period' };
        }

        const { start, end, label } = getReportRange(input.month, input.year);
        const targetHospital = (input.hospital || '').trim();

        let patients: Patient[] = [];
        if (input.patientIds !== undefined) {
            if (input.patientIds.length === 0) {
                return { success: false, error: 'No patients available for this report scope.' };
            }
            const uniqueIds = Array.from(new Set(input.patientIds));
            const allowedIds = await filterToAccessiblePatientIds(firestore, uniqueIds, user);
            if (allowedIds.length === 0) {
                return { success: false, error: 'No accessible patients found for this report.' };
            }

            const refs = allowedIds.map((id) => firestore.collection(PATIENTS_COLLECTION).doc(id));
            const docs = await firestore.getAll(...refs);
            patients = docs
                .filter((doc) => doc.exists)
                .map((doc) => ({ id: doc.id, ...convertDates(doc.data()) } as Patient));
        } else {
            const res = await getPatients({ pageSize: 2000, hospital: targetHospital || undefined });
            if (!res.success || !res.data) {
                return { success: false, error: res.error || 'Failed to load patients' };
            }
            patients = res.data;
        }

        if (targetHospital) {
            patients = patients.filter((p) => (p.hospital || '').toLowerCase() === targetHospital.toLowerCase());
        }
        // Caregivers are in the directory for a patient; they are not patients treated.
        patients = patients.filter((p) => p.recordType !== 'caregiver');

        if (patients.length === 0) {
            return { success: false, error: 'No patients available for this report scope.' };
        }

        const patientIds = patients.map((p) => p.id).filter(Boolean) as string[];
        const interactions = await fetchInteractionsForPatientIds(firestore, patientIds);
        const interactionsInRange = interactions.filter((i) => isDateInRange(i.date, start, end));
        const patientMap = new Map(patients.map((p) => [p.id as string, p]));
        const patientEmailToAgeBucket = new Map<string, 'adult' | 'pediatric'>();

        let totalAdult = 0;
        let totalPediatric = 0;
        let newAdult = 0;
        let newPediatric = 0;

        for (const patient of patients) {
            const adult = isAdultPatient(patient, end);
            if (adult) totalAdult += 1;
            else totalPediatric += 1;

            if (patient.contactInfo?.email) {
                patientEmailToAgeBucket.set(patient.contactInfo.email.toLowerCase(), adult ? 'adult' : 'pediatric');
            }

            if (isDateInRange(patient.createdAt, start, end)) {
                if (adult) newAdult += 1;
                else newPediatric += 1;
            }
        }

        const erAdultSet = new Set<string>();
        const erPediatricSet = new Set<string>();
        const admissionAdultSet = new Set<string>();
        const admissionPediatricSet = new Set<string>();
        const routineAdultSet = new Set<string>();
        const routinePediatricSet = new Set<string>();

        const erOrAdmissionAdultSupport = createEmptySupportCounts();
        const afterDischargeSupport = createEmptySupportCounts();
        const routineSupportAll = createEmptySupportCounts();

        for (const interaction of interactionsInRange) {
            const patientId = interaction.patientId;
            const patient = patientMap.get(patientId);
            if (!patient) continue;
            const adult = isAdultPatient(patient, end);
            const { isEr, isAdmission, isRoutine, isAfterDischarge } = classifyInteraction(interaction);

            if (isEr) {
                if (adult) erAdultSet.add(patientId);
                else erPediatricSet.add(patientId);
            }
            if (isAdmission) {
                if (adult) admissionAdultSet.add(patientId);
                else admissionPediatricSet.add(patientId);
            }
            if (isRoutine) {
                if (adult) routineAdultSet.add(patientId);
                else routinePediatricSet.add(patientId);
                incrementSupportCounts(routineSupportAll, interaction.supportTypes);
            }
            if (adult && (isEr || isAdmission)) {
                incrementSupportCounts(erOrAdmissionAdultSupport, interaction.supportTypes);
            }
            if (isAfterDischarge) {
                incrementSupportCounts(afterDischargeSupport, interaction.supportTypes);
            }
        }

        const quality = {
            er: {
                quality: { total: 0, pediatric: 0, adult: 0 },
                subQuality: { total: 0, pediatric: 0, adult: 0 },
            },
            admission: {
                quality: { total: 0, pediatric: 0, adult: 0 },
                subQuality: { total: 0, pediatric: 0, adult: 0 },
            },
        };

        try {
            const submissions = await fetchAllSubmissionsAdmin();
            const relevantSubmissions = submissions.filter((s) => {
                if (!isDateInRange(s.submittedAt, start, end)) return false;
                if (!targetHospital) return true;
                const candidateHospital =
                    (s.hospital as string) ||
                    (s.hospitalName as string) ||
                    (s.primaryHospital as string) ||
                    (s['hospital-on'] as string) ||
                    '';
                return candidateHospital.toLowerCase() === targetHospital.toLowerCase();
            });

            for (const submission of relevantSubmissions) {
                const rating = Number(submission.rating ?? 0);
                if (!Number.isFinite(rating) || rating <= 0) continue;

                const dept = String((submission.department as string) || (submission.visitType as string) || '').toLowerCase();
                const inEr = dept.includes('er') || dept.includes('ed') || dept.includes('emergency');
                const inAdmission = dept.includes('inpatient') || dept.includes('admission') || dept.includes('ward');
                if (!inEr && !inAdmission) continue;

                const email = String((submission.email as string) || '').toLowerCase();
                const bucket = patientEmailToAgeBucket.get(email);

                const qualityBucket = rating >= 7 ? 'quality' : rating <= 4 ? 'subQuality' : null;
                if (!qualityBucket) continue;

                const section = inEr ? quality.er : quality.admission;
                section[qualityBucket].total += 1;
                if (bucket === 'adult') section[qualityBucket].adult += 1;
                if (bucket === 'pediatric') section[qualityBucket].pediatric += 1;
            }
        } catch (error) {
            console.warn('Failed to enrich report with feedback quality data:', error);
        }

        const reportData: ProgramReportData = {
            scope: patientIds.length === 1 ? 'single' : 'roster',
            month: input.month,
            year: input.year,
            hospital: targetHospital || 'All Hospitals',
            generatedAt: new Date().toISOString(),
            patientDisplayName: patientIds.length === 1 ? patients[0]?.fullName : undefined,
            reportingLabel: label,
            section1: {
                totalPatientsTreated: {
                    adult: totalAdult,
                    pediatric: totalPediatric,
                },
                newPatientsTreated: {
                    adult: newAdult,
                    pediatric: newPediatric,
                },
                waitTimeForAccessToCare: 'Not provided',
                transitionalReferralsFromPediatric: 0,
                qualityOfCare: quality,
            },
            section2: {
                supportedInHospital: {
                    er: {
                        pediatric: erPediatricSet.size,
                        adult: erAdultSet.size,
                    },
                    afterAdmission: {
                        pediatric: admissionPediatricSet.size,
                        adult: admissionAdultSet.size,
                    },
                    total: {
                        pediatric: new Set([...erPediatricSet, ...admissionPediatricSet]).size,
                        adult: new Set([...erAdultSet, ...admissionAdultSet]).size,
                    },
                },
                referredToHematologistBeforeDischarge: {
                    pediatric: 'unknown',
                    adult: 'unknown',
                },
                painCrisisAnalgesicsWithin60Minutes: {
                    pediatric: 'unknown',
                    adult: 'unknown',
                },
                routineClinicalVisitSupportCount: {
                    pediatric: routinePediatricSet.size,
                    adult: routineAdultSet.size,
                },
                supportDuringErOrAdmissionAdult: erOrAdmissionAdultSupport,
                supportAfterDischargeAllPatients: afterDischargeSupport,
            },
            section3: {
                supportDuringRoutineClinicalVisitAllPatients: routineSupportAll,
                notes:
                    'Autogenerated draft. Metrics without structured source data are set to "unknown" or defaults and should be reviewed before export.',
            },
        };

        return { success: true, data: reportData };
    } catch (error) {
        console.error('Error collating program report:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to collate report data' };
    }
}

export async function exportProgramReportPdf(reportData: ProgramReportData): Promise<{ error?: string; pdfBase64?: string }> {
    try {
        await getCurrentUser();
        const { generateProgramReportPdf } = await import('@/lib/program-report-pdf');
        const pdfBytes = await generateProgramReportPdf(reportData);
        if (!pdfBytes) return { error: 'Failed to generate PDF' };
        return { pdfBase64: Buffer.from(pdfBytes).toString('base64') };
    } catch (error) {
        console.error('Error exporting program report PDF:', error);
        return { error: 'Failed to generate PDF' };
    }
}

export async function exportPatientsToCSV(patientIds?: string[]) {
    try {
        const user = await getCurrentUser();
        const all = await loadAccessiblePatients(user);
        const wanted = patientIds && patientIds.length > 0 ? new Set(patientIds) : null;
        const patients = wanted ? all.filter(p => p.id && wanted.has(p.id)) : all;
        const byId = new Map(all.map(p => [p.id, p]));

        const headers = [
            'ID', 'Type', 'Full Name', 'Date of Birth', 'Hospital', 'Region', 'MRN', 'Diagnosis',
            'Case Status', 'Consent Status', 'Linked People', 'Last Interaction', 'Next Follow-up', 'Created At',
        ];
        const rows = patients.map(p => [
            p.id || '',
            p.recordType === 'caregiver' ? 'Caregiver' : 'Patient',
            p.fullName,
            p.dateOfBirth ? new Date(p.dateOfBirth) : '',
            p.hospital,
            p.region,
            p.mrn || '',
            p.diagnosis || '',
            p.caseStatus,
            p.consentStatus,
            (p.relationships || [])
                .map(r => byId.get(r.patientId) ? `${byId.get(r.patientId)!.fullName} (${relationshipLabel(r.type)})` : '')
                .filter(Boolean),
            p.lastInteraction?.date ? new Date(p.lastInteraction.date) : '',
            p.nextFollowUpDate ? new Date(p.nextFollowUpDate) : '',
            p.createdAt ? new Date(p.createdAt) : '',
        ]);

        await logPatientAudit(user, 'patient.export', { patientIds: patients.map(p => p.id as string), meta: { format: 'csv' } });
        return { success: true, data: toCsv(headers, rows), count: patients.length };
    } catch (error) {
        console.error('Error exporting patients:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to export patients' };
    }
}

// --- Linked people (households) ---

/**
 * Link two records. `type` is how `otherId` relates to `patientId`
 * ("<other> is this patient's parent"); the inverse is stored on the other record.
 */
export async function linkPatients(patientId: string, otherId: string, type: RelationshipType) {
    try {
        const user = await getCurrentUser();
        if (!RELATIONSHIP_TYPES.includes(type)) return { success: false, error: 'Invalid relationship' };
        if (patientId === otherId) return { success: false, error: 'A person cannot be linked to themselves' };
        await assertPatientAccess(patientId, user);
        await assertPatientAccess(otherId, user);
        const firestore = getAdminFirestore();
        const refA = firestore.collection(PATIENTS_COLLECTION).doc(patientId);
        const refB = firestore.collection(PATIENTS_COLLECTION).doc(otherId);
        await firestore.runTransaction(async (tx) => {
            const [a, b] = await Promise.all([tx.get(refA), tx.get(refB)]);
            if (!a.exists || !b.exists) throw new Error('Patient not found');
            tx.update(refA, { relationships: upsertRelationship(a.data()?.relationships, otherId, type), updatedAt: FieldValue.serverTimestamp() });
            tx.update(refB, { relationships: upsertRelationship(b.data()?.relationships, patientId, INVERSE_RELATIONSHIP[type]), updatedAt: FieldValue.serverTimestamp() });
        });
        await logPatientAudit(user, 'patient.link', { patientIds: [patientId, otherId], meta: { type } });
        revalidatePath(`/patients/${patientId}`);
        return { success: true };
    } catch (error) {
        console.error('Error linking patients:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to link' };
    }
}

export async function unlinkPatients(patientId: string, otherId: string) {
    try {
        const user = await getCurrentUser();
        await assertPatientAccess(patientId, user);
        const firestore = getAdminFirestore();
        const refA = firestore.collection(PATIENTS_COLLECTION).doc(patientId);
        const refB = firestore.collection(PATIENTS_COLLECTION).doc(otherId);
        await firestore.runTransaction(async (tx) => {
            const [a, b] = await Promise.all([tx.get(refA), tx.get(refB)]);
            if (a.exists) tx.update(refA, { relationships: removeRelationship(a.data()?.relationships, otherId), updatedAt: FieldValue.serverTimestamp() });
            if (b.exists) tx.update(refB, { relationships: removeRelationship(b.data()?.relationships, patientId), updatedAt: FieldValue.serverTimestamp() });
        });
        await logPatientAudit(user, 'patient.unlink', { patientIds: [patientId, otherId] });
        revalidatePath(`/patients/${patientId}`);
        return { success: true };
    } catch (error) {
        console.error('Error unlinking patients:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to unlink' };
    }
}

/**
 * Add a guardian/caregiver (or other family member) as a lightweight linked
 * record. They share the patient's region and hospital. If we later support
 * them directly, logging an interaction gives them their own directory row.
 */
export async function addLinkedPerson(
    patientId: string,
    person: { fullName: string; relationship: RelationshipType; email?: string; phone?: string; recordType?: 'patient' | 'caregiver'; dateOfBirth?: string }
) {
    try {
        const user = await getCurrentUser();
        const patient = await assertPatientAccess(patientId, user);
        if (!RELATIONSHIP_TYPES.includes(person.relationship)) return { success: false, error: 'Invalid relationship' };
        const fullName = normalizeName(person.fullName);
        if (!fullName) return { success: false, error: 'Name is required' };
        const firestore = getAdminFirestore();
        const recordType = person.recordType === 'patient' ? 'patient' : 'caregiver';
        const ref = firestore.collection(PATIENTS_COLLECTION).doc();
        const data = stripUndefined({
            ...patientSchema.parse({
                recordType,
                fullName,
                dateOfBirth: person.dateOfBirth ? new Date(`${person.dateOfBirth}T12:00:00`) : undefined,
                hospital: patient.hospital || 'To be confirmed',
                region: patient.region || 'Unknown',
                diagnosis: recordType === 'patient' ? (patient.diagnosis || 'Sickle Cell Disease') : undefined,
                contactInfo: { email: (person.email || '').trim(), phone: (person.phone || '').trim(), address: patient.contactInfo?.address || '' },
                preferredCommunication: 'email',
                consentStatus: patient.consentStatus || 'not_obtained',
                caseStatus: 'active',
            }),
            regionSource: 'household',
            regionNeedsReview: Boolean(patient.regionNeedsReview),
            relationships: [{ patientId, type: INVERSE_RELATIONSHIP[person.relationship] }],
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            createdBy: user.email,
            createdByUid: user.uid,
        } as Record<string, unknown>);
        await firestore.runTransaction(async (tx) => {
            const snap = await tx.get(firestore.collection(PATIENTS_COLLECTION).doc(patientId));
            tx.set(ref, data);
            tx.update(snap.ref, { relationships: upsertRelationship(snap.data()?.relationships, ref.id, person.relationship), updatedAt: FieldValue.serverTimestamp() });
        });
        await logPatientAudit(user, 'patient.create', { patientIds: [ref.id, patientId], meta: { via: 'linked_person' } });
        revalidatePath(`/patients/${patientId}`);
        return { success: true, id: ref.id };
    } catch (error) {
        console.error('Error adding linked person:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to add person' };
    }
}

/** Minimal records of the people linked to a patient (for the profile's household card). */
export async function getLinkedPeople(patientId: string): Promise<{ success: boolean; data: Array<{ relationship: RelationshipType; patient: Patient }>; error?: string }> {
    try {
        const user = await getCurrentUser();
        const patient = await assertPatientAccess(patientId, user);
        const rels = (patient.relationships || []) as PatientRelationship[];
        if (rels.length === 0) return { success: true, data: [] };
        const firestore = getAdminFirestore();
        const snaps = await firestore.getAll(...rels.map(r => firestore.collection(PATIENTS_COLLECTION).doc(r.patientId)));
        const data = snaps.flatMap((snap, i) => {
            if (!snap.exists) return [];
            const p = { id: snap.id, ...convertDates(snap.data()) } as Patient;
            if (!actorCanSee(user, p.region)) return [];
            return [{ relationship: rels[i].type, patient: p }];
        });
        return { success: true, data };
    } catch (error) {
        return { success: false, data: [], error: error instanceof Error ? error.message : 'Failed to load linked people' };
    }
}

// --- Region review (super-admin) ---

export interface RegionReviewItem {
    id: string;
    fullName: string;
    recordType: 'patient' | 'caregiver';
    hospital: string;
    intakeCity?: string;
    postalPrefix?: string;
    currentRegion: string;
    suggestion: RegionSuggestion;
}

function regionInputFor(p: Patient) {
    return { city: p.intakeCity || p.intakeRegionResolution, postalCode: p.postalPrefix, hospital: p.hospital, address: p.contactInfo?.address };
}

/** Everyone without a confirmed region, with the best suggestion for each. */
export async function getRegionReviewQueue(): Promise<{ success: boolean; data: RegionReviewItem[]; regions: string[]; error?: string }> {
    try {
        const user = await requireSuperAdminActor();
        const firestore = getAdminFirestore();
        const ctx = await loadRegionContext(firestore);
        const patients = await loadAccessiblePatients(user);
        const data = patients
            .filter(p => !p.region || p.region === 'Unknown' || p.regionNeedsReview)
            .map(p => ({
                id: p.id as string,
                fullName: p.fullName,
                recordType: (p.recordType === 'caregiver' ? 'caregiver' : 'patient') as 'patient' | 'caregiver',
                hospital: p.hospital,
                intakeCity: p.intakeCity || p.intakeRegionResolution,
                postalPrefix: p.postalPrefix,
                currentRegion: p.region || 'Unknown',
                suggestion: suggestRegion(regionInputFor(p), ctx),
            }));
        return { success: true, data, regions: ctx.regions.filter(r => r !== 'Unknown') };
    } catch (error) {
        return { success: false, data: [], regions: [], error: error instanceof Error ? error.message : 'Failed to load review queue' };
    }
}

/**
 * Confirm regions from the review queue. Optionally remember a city -> region
 * pair (Settings > Regions) so future intakes from that city map on their own.
 */
export async function applyRegionAssignments(
    assignments: Array<{ patientId: string; region: string; rememberCity?: boolean }>
): Promise<{ success: boolean; updated: number; rememberedCities: string[]; error?: string }> {
    try {
        const user = await requireSuperAdminActor();
        const firestore = getAdminFirestore();
        const ctx = await loadRegionContext(firestore);
        const valid = assignments.filter(a => a.patientId && ctx.regions.includes(a.region) && a.region !== 'Unknown');
        const remember = new Map<string, string>();
        let updated = 0;
        for (const a of valid) {
            const ref = firestore.collection(PATIENTS_COLLECTION).doc(a.patientId);
            const snap = await ref.get();
            if (!snap.exists) continue;
            const p = convertDates(snap.data()) as Patient;
            const batch = firestore.batch();
            batch.update(ref, { region: a.region, regionSource: 'admin_review', regionNeedsReview: false, updatedAt: FieldValue.serverTimestamp(), updatedBy: user.email });
            // Caregiver-only records linked to this patient follow them.
            for (const rel of p.relationships || []) {
                const relSnap = await firestore.collection(PATIENTS_COLLECTION).doc(rel.patientId).get();
                const rd = relSnap.data();
                if (relSnap.exists && rd?.recordType === 'caregiver' && (!rd.region || rd.region === 'Unknown')) {
                    batch.update(relSnap.ref, { region: a.region, regionSource: 'household', regionNeedsReview: false, updatedAt: FieldValue.serverTimestamp() });
                }
            }
            await batch.commit();
            updated += 1;
            const citySlug = slugify(normalizeCityValue(p.intakeCity || ''));
            if (a.rememberCity && citySlug && citySlug !== 'other') remember.set(citySlug, a.region);
        }
        if (remember.size > 0) {
            // A saved map replaces the built-in defaults for form routing, so start from the defaults when nothing is saved yet.
            const ref = firestore.collection('config').doc(REGION_MAPPINGS_DOC);
            const snap = await ref.get();
            const saved = (snap.exists ? (snap.data()?.mappings as Record<string, string>) : null) || {};
            const base = Object.keys(saved).length > 0 ? saved : { ...DEFAULT_CITY_TO_REGION };
            await ref.set({ mappings: { ...base, ...Object.fromEntries(remember) }, updatedAt: FieldValue.serverTimestamp(), updatedBy: user.email }, { merge: true });
        }
        await logPatientAudit(user, 'patient.region_assign', { patientIds: valid.map(a => a.patientId), meta: { remembered: remember.size } });
        revalidatePath('/patients');
        return { success: true, updated, rememberedCities: [...remember.keys()] };
    } catch (error) {
        return { success: false, updated: 0, rememberedCities: [], error: error instanceof Error ? error.message : 'Failed to assign regions' };
    }
}

/** Fill in every region we can be certain of (from city, or two agreeing clues). Safe to re-run. */
export async function autoAssignCertainRegions(): Promise<{ success: boolean; updated: number; remaining: number; error?: string }> {
    try {
        const user = await requireSuperAdminActor();
        const firestore = getAdminFirestore();
        const ctx = await loadRegionContext(firestore);
        const patients = await loadAccessiblePatients(user);
        const pending = patients.filter(p => !p.region || p.region === 'Unknown');
        const updates: Array<{ id: string; region: string; source: RegionSource }> = [];
        for (const p of pending) {
            const s = suggestRegion(regionInputFor(p), ctx);
            if (s.confidence === 'certain') updates.push({ id: p.id as string, region: s.region, source: s.source || 'intake_city' });
        }
        for (let i = 0; i < updates.length; i += 400) {
            const batch = firestore.batch();
            updates.slice(i, i + 400).forEach(u => batch.update(firestore.collection(PATIENTS_COLLECTION).doc(u.id), {
                region: u.region, regionSource: u.source, regionNeedsReview: false, updatedAt: FieldValue.serverTimestamp(),
            }));
            await batch.commit();
        }
        if (updates.length) await logPatientAudit(user, 'patient.region_assign', { patientIds: updates.map(u => u.id), meta: { auto: true } });
        revalidatePath('/patients');
        return { success: true, updated: updates.length, remaining: pending.length - updates.length };
    } catch (error) {
        return { success: false, updated: 0, remaining: 0, error: error instanceof Error ? error.message : 'Failed to assign regions' };
    }
}

// --- Workspace context ---

export interface PatientWorkspaceContext {
    isSuperAdmin: boolean;
    /** Regions this person can see, or null for all. */
    regionScope: string[] | null;
    regions: string[];
    /** People whose region still needs an admin to confirm (super-admin only). */
    regionReviewCount: number;
}

/** What the patient screens need to know about the signed-in coordinator. */
export async function getPatientWorkspaceContext(): Promise<{ success: true; data: PatientWorkspaceContext } | { success: false; error: string }> {
    try {
        const user = await getCurrentUser();
        const firestore = getAdminFirestore();
        const regions = (await getRegions()).filter(r => r !== 'Unknown');
        let regionReviewCount = 0;
        if (user.isSuperAdmin) {
            const [unknown, flagged] = await Promise.all([
                firestore.collection(PATIENTS_COLLECTION).where('region', '==', 'Unknown').count().get(),
                firestore.collection(PATIENTS_COLLECTION).where('regionNeedsReview', '==', true).count().get(),
            ]);
            regionReviewCount = Math.max(unknown.data().count, flagged.data().count);
        }
        return { success: true, data: { isSuperAdmin: user.isSuperAdmin, regionScope: user.regionScope, regions, regionReviewCount } };
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Not allowed' };
    }
}

/** Live preview of the region a city / postal code / hospital maps to (shown on the add form). */
export async function previewRegion(input: { city?: string; postalCode?: string; hospital?: string }): Promise<{ success: boolean; suggestion?: RegionSuggestion; error?: string }> {
    try {
        await getCurrentUser();
        const ctx = await loadRegionContext(getAdminFirestore());
        return { success: true, suggestion: suggestRegion(input, ctx) };
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Failed' };
    }
}

/** People already in the directory who look like the person being added. */
export async function findPossibleDuplicates(person: { fullName: string; dateOfBirth?: string; email?: string; phone?: string; mrn?: string }): Promise<{ success: boolean; data: Array<DuplicateMatch & { hospital: string; region: string }>; error?: string }> {
    try {
        const user = await getCurrentUser();
        if (!person.fullName || person.fullName.trim().length < 3) return { success: true, data: [] };
        const patients = await loadAccessiblePatients(user);
        const byId = new Map(patients.map(p => [p.id as string, p]));
        const matches = findDuplicates(
            { fullName: person.fullName, dateOfBirth: person.dateOfBirth, email: person.email, phone: person.phone, mrn: person.mrn },
            patients.map(p => ({ id: p.id as string, fullName: p.fullName, dateOfBirth: p.dateOfBirth, email: p.contactInfo?.email, phone: p.contactInfo?.phone, mrn: p.mrn })),
            3
        );
        return { success: true, data: matches.map(m => ({ ...m, hospital: byId.get(m.id)?.hospital || '', region: byId.get(m.id)?.region || '' })) };
    } catch (error) {
        return { success: false, data: [], error: error instanceof Error ? error.message : 'Failed' };
    }
}

/**
 * Fix the "everyone was born on January 1" records made by the old intake
 * screen: take the real date of birth from the person's consent form when it
 * is there, otherwise clear it so it shows as missing. Super-admin only; safe to re-run.
 */
export async function repairPlaceholderBirthDates(): Promise<{ success: boolean; fixed: number; cleared: number; error?: string }> {
    try {
        const user = await requireSuperAdminActor();
        const firestore = getAdminFirestore();
        const patients = await loadAccessiblePatients(user);
        const targets = patients.filter(p => isPlaceholderDob(p.dateOfBirth, Boolean(p.sourceSubmissionId)));
        let fixed = 0;
        let cleared = 0;
        for (const p of targets) {
            let realDob: string | undefined;
            if (p.sourceSurveyId && p.sourceSubmissionId) {
                const sub = await firestore.collection('surveys').doc(p.sourceSurveyId).collection('submissions').doc(p.sourceSubmissionId).get();
                const data = sub.data() || {};
                let best = 0;
                for (const i of [1, 2, 3]) {
                    const name = (data[`individual${i}Name`] || '').toString();
                    const dob = toDateInput(data[`individual${i}DOB`]);
                    if (!name || !dob || dob === '2000-01-01') continue;
                    const score = nameSimilarity(name, p.fullName);
                    if (score >= 0.85 && score > best) { best = score; realDob = dob; }
                }
            }
            await firestore.collection(PATIENTS_COLLECTION).doc(p.id as string).update(
                realDob
                    ? { dateOfBirth: new Date(`${realDob}T12:00:00`), updatedAt: FieldValue.serverTimestamp() }
                    : { dateOfBirth: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() }
            );
            if (realDob) fixed += 1; else cleared += 1;
        }
        if (targets.length) await logPatientAudit(user, 'patient.update', { patientIds: targets.map(p => p.id as string), meta: { repair: 'placeholder_dob' } });
        revalidatePath('/patients');
        return { success: true, fixed, cleared };
    } catch (error) {
        return { success: false, fixed: 0, cleared: 0, error: error instanceof Error ? error.message : 'Failed' };
    }
}

/** How many records still carry the old January 1 placeholder (super-admin). */
export async function countPlaceholderBirthDates(): Promise<number> {
    try {
        const user = await requireSuperAdminActor();
        const patients = await loadAccessiblePatients(user);
        return patients.filter(p => isPlaceholderDob(p.dateOfBirth, Boolean(p.sourceSubmissionId))).length;
    } catch {
        return 0;
    }
}

// --- Send a form from a profile ---

export interface SendableForm {
    id: string;
    title: string;
    /** Suggested first: consent forms, then hospital report forms. */
    kind: 'consent' | 'hospital' | 'other';
}

/** Forms on the platform that can be sent to a person. */
export async function listSendableForms(): Promise<{ success: boolean; data: SendableForm[]; error?: string }> {
    try {
        await getCurrentUser();
        const snap = await getAdminFirestore().collection('surveys').get();
        const order = { consent: 0, hospital: 1, other: 2 } as const;
        const data: SendableForm[] = snap.docs
            .map(d => {
                const s = d.data();
                const title = String(s.title || 'Untitled form');
                const kind: SendableForm['kind'] = isConsentForm(s) ? 'consent' : /hospital/i.test(title) ? 'hospital' : 'other';
                return { id: d.id, title, kind, archived: Boolean(s.archived || s.isArchived) };
            })
            .filter(f => !f.archived)
            .map(({ archived: _a, ...f }) => f)
            .sort((a, b) => order[a.kind] - order[b.kind] || a.title.localeCompare(b.title));
        return { success: true, data };
    } catch (error) {
        return { success: false, data: [], error: error instanceof Error ? error.message : 'Failed to load forms' };
    }
}

/**
 * Create a personal link to a form for this person and, if asked, email it.
 * When they submit, the response is linked to this profile (and a consent form
 * fills in any blank details).
 */
export async function sendFormRequest(
    patientId: string,
    input: { surveyId: string; send: 'email' | 'link'; to?: string; note?: string }
): Promise<{ success: true; link: string; emailed: boolean; emailError?: string } | { success: false; error: string }> {
    try {
        const user = await getCurrentUser();
        const patient = await assertPatientAccess(patientId, user);
        const firestore = getAdminFirestore();
        const surveySnap = await firestore.collection('surveys').doc(input.surveyId).get();
        if (!surveySnap.exists) return { success: false, error: 'That form no longer exists.' };
        const surveyTitle = String(surveySnap.data()?.title || 'form');
        const to = (input.to || '').trim();
        if (input.send === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { success: false, error: 'Enter a valid email address.' };

        const token = newRequestToken();
        const expiresAt = new Date(Date.now() + FORM_REQUEST_TTL_DAYS * 86400000);
        const link = `${getPortalUrl()}/survey/${encodeURIComponent(input.surveyId)}?r=${token}`;
        await firestore.collection(FORM_REQUESTS_COLLECTION).doc(token).set({
            patientId,
            surveyId: input.surveyId,
            surveyTitle,
            sentTo: input.send === 'email' ? to : '',
            channel: input.send,
            status: 'sent',
            createdAt: FieldValue.serverTimestamp(),
            createdBy: user.email,
            expiresAt,
        });

        let emailed = false;
        let emailError: string | undefined;
        if (input.send === 'email') {
            const firstName = splitName(normalizeName(patient.fullName || '')).first.split(' ')[0] || '';
            const res = await sendFormRequestEmail({
                to,
                replyTo: user.email || undefined,
                firstName,
                formTitle: surveyTitle,
                link,
                note: input.note,
                senderName: 'The SCAGO patient support team',
            });
            emailed = res.success;
            emailError = res.error;
            if (!res.success) await firestore.collection(FORM_REQUESTS_COLLECTION).doc(token).update({ channel: 'link', sentTo: '' });
        }
        await logPatientAudit(user, 'patient.form_request', { patientIds: [patientId], meta: { surveyId: input.surveyId, channel: emailed ? 'email' : 'link' } });
        return { success: true, link, emailed, emailError };
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Failed to create the form link' };
    }
}

/** Forms sent to this person, newest first. */
export async function getFormRequests(patientId: string): Promise<{ success: boolean; data: FormRequestRecord[]; error?: string }> {
    try {
        const user = await getCurrentUser();
        await assertPatientAccess(patientId, user);
        const snap = await getAdminFirestore().collection(FORM_REQUESTS_COLLECTION).where('patientId', '==', patientId).get();
        const data = snap.docs.map(d => recordFromDoc(d.id, d.data())).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        // The token is the credential; only show the first characters to staff.
        return { success: true, data: data.map(r => ({ ...r, id: r.id })) };
    } catch (error) {
        return { success: false, data: [], error: error instanceof Error ? error.message : 'Failed to load forms' };
    }
}

/** Stop a sent link from working (e.g. sent to the wrong address). */
export async function cancelFormRequest(patientId: string, requestId: string): Promise<{ success: boolean; error?: string }> {
    try {
        const user = await getCurrentUser();
        await assertPatientAccess(patientId, user);
        const ref = getAdminFirestore().collection(FORM_REQUESTS_COLLECTION).doc(requestId);
        const snap = await ref.get();
        if (!snap.exists || snap.data()?.patientId !== patientId) return { success: false, error: 'Not found' };
        if (snap.data()?.status !== 'sent') return { success: false, error: 'This form was already completed.' };
        await ref.update({ status: 'cancelled', cancelledAt: FieldValue.serverTimestamp(), cancelledBy: user.email });
        await logPatientAudit(user, 'patient.form_request', { patientIds: [patientId], meta: { cancelled: true } });
        return { success: true };
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Failed' };
    }
}

// --- Spreadsheet import ---

export interface ImportPreviewRow {
    rowNumber: number;
    duplicates: Array<DuplicateMatch & { hospital: string }>;
    /** Earlier row in this same file that looks like the same person. */
    sameAsRow?: number;
    region: RegionSuggestion;
}

const MAX_IMPORT_ROWS = 2000;

/** Check each row against the directory (and the rest of the file) before anything is saved. */
export async function previewImport(rows: ImportRow[]): Promise<{ success: boolean; data: ImportPreviewRow[]; error?: string }> {
    try {
        const user = await getCurrentUser();
        if (rows.length > MAX_IMPORT_ROWS) return { success: false, data: [], error: `Import up to ${MAX_IMPORT_ROWS} rows at a time.` };
        const firestore = getAdminFirestore();
        const [patients, ctx] = await Promise.all([loadAccessiblePatients(user), loadRegionContext(firestore)]);
        const existing = patients.map(p => ({ id: p.id as string, fullName: p.fullName, dateOfBirth: p.dateOfBirth, email: p.contactInfo?.email, phone: p.contactInfo?.phone, mrn: p.mrn }));
        const hospitalById = new Map(patients.map(p => [p.id as string, p.hospital]));
        const seen: Array<{ id: string; fullName: string; dateOfBirth?: string; email?: string; phone?: string; mrn?: string }> = [];
        const data = rows.map((r) => {
            const person = { fullName: r.fullName, dateOfBirth: r.dateOfBirth, email: r.email, phone: r.phone, mrn: r.mrn };
            const duplicates = r.fullName ? findDuplicates(person, existing, 3).map(d => ({ ...d, hospital: hospitalById.get(d.id) || '' })) : [];
            const inFile = r.fullName ? findDuplicates(person, seen, 1).find(d => d.strength === 'exact') : undefined;
            seen.push({ id: String(r.rowNumber), ...person });
            return {
                rowNumber: r.rowNumber,
                duplicates,
                sameAsRow: inFile ? Number(inFile.id) : undefined,
                region: suggestRegion({ city: r.city, postalCode: r.postalCode, hospital: r.hospital, address: r.address }, ctx),
            };
        });
        return { success: true, data };
    } catch (error) {
        return { success: false, data: [], error: error instanceof Error ? error.message : 'Could not check the file' };
    }
}

export interface ImportDecision {
    row: ImportRow;
    /** create = new record; update = fill blanks on an existing record; skip. */
    action: 'create' | 'update' | 'skip';
    existingId?: string;
}

/**
 * Save an import. New people get their region from their city / postal code
 * (or wait for an admin); a parent or guardian column becomes a linked
 * caregiver contact. "Update" only fills fields that are blank today.
 */
export async function commitImport(
    decisions: ImportDecision[],
    options: { region?: string } = {}
): Promise<{ success: boolean; created: number; updated: number; skipped: number; interactions?: number; batchId?: string; error?: string }> {
    try {
        const user = await getCurrentUser();
        // A region for the whole file (e.g. one coordinator's tracker) is a super-admin choice,
        // like picking a region by hand on the add form; resolveRegionFields enforces that.
        const fileRegion = typeof options.region === 'string' ? options.region : undefined;
        if (decisions.length > MAX_IMPORT_ROWS) return { success: false, created: 0, updated: 0, skipped: 0, error: `Import up to ${MAX_IMPORT_ROWS} rows at a time.` };
        const firestore = getAdminFirestore();
        const ctx = await loadRegionContext(firestore);
        const batchId = `import_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
        let created = 0;
        let updated = 0;
        let skipped = 0;
        let interactions = 0;
        const touched: string[] = [];
        const refreshAfter: string[] = [];
        const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00`) : undefined);
        /** The row's interaction as a stored document, or null when it has none. */
        const interactionDoc = (r: ImportRow, patientId: string): Record<string, unknown> | null => {
            const i = r.interaction;
            const date = i ? day(i.date) : undefined;
            const notes = i ? text(i.notes, 5000) : '';
            if (!i || !date || !notes) return null;
            const followUpDate = day(i.followUpDate);
            return stripUndefined({
                patientId,
                date,
                type: 'other',
                category: 'Imported from tracker',
                supportTypes: (Array.isArray(i.supportTypes) ? i.supportTypes : []).map(t => text(t, 120)).filter(Boolean).slice(0, 12),
                notes,
                outcome: text(i.outcome, 500),
                followUpDate,
                importBatchId: batchId,
                createdBy: user.email,
                createdAt: FieldValue.serverTimestamp(),
            } as Record<string, unknown>);
        };
        let batch = firestore.batch();
        let ops = 0;
        const flush = async () => { if (ops) { await batch.commit(); batch = firestore.batch(); ops = 0; } };
        const text = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

        for (const d of decisions) {
            const r = d.row;
            const fullName = normalizeName(text(r.fullName, 200));
            if (d.action === 'skip' || !fullName) { skipped += 1; continue; }
            const dob = r.dateOfBirth && /^\d{4}-\d{2}-\d{2}$/.test(r.dateOfBirth) ? new Date(`${r.dateOfBirth}T12:00:00`) : undefined;
            const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(r.email)) ? text(r.email).toLowerCase() : '';
            const address = [text(r.address), text(r.city), text(r.postalCode, 10).toUpperCase()].filter(Boolean).join(', ');

            if (d.action === 'update' && d.existingId) {
                const existing = await assertPatientAccess(d.existingId, user).catch(() => null);
                if (!existing) { skipped += 1; continue; }
                const contact = { ...(existing.contactInfo || {}) } as Record<string, string>;
                const patch: Record<string, unknown> = {};
                if (!contact.email && email) contact.email = email;
                if (!contact.phone && text(r.phone)) contact.phone = text(r.phone, 40);
                if (!contact.address && address) contact.address = address;
                patch.contactInfo = contact;
                if ((!existing.dateOfBirth || isPlaceholderDob(existing.dateOfBirth, Boolean(existing.sourceSubmissionId))) && dob) patch.dateOfBirth = dob;
                if (!existing.mrn && text(r.mrn)) patch.mrn = text(r.mrn, 60);
                if (!existing.intakeCity && text(r.city)) patch.intakeCity = text(r.city, 80);
                if (!existing.postalPrefix && postalPrefix(r.postalCode)) patch.postalPrefix = postalPrefix(r.postalCode);
                if (!existing.referral && text(r.referralSource)) patch.referral = { notes: `Referral source: ${text(r.referralSource, 200)}` };
                if (!existing.notes && text(r.notes)) patch.notes = text(r.notes, 2000);
                batch.update(firestore.collection(PATIENTS_COLLECTION).doc(d.existingId), { ...patch, updatedAt: FieldValue.serverTimestamp(), updatedBy: user.email });
                ops += 1; updated += 1; touched.push(d.existingId);
                const doc = interactionDoc(r, d.existingId);
                if (doc) {
                    batch.set(firestore.collection(INTERACTIONS_COLLECTION).doc(), doc);
                    ops += 1; interactions += 1; refreshAfter.push(d.existingId);
                }
            } else {
                const region = resolveRegionFields({ city: r.city, postalCode: r.postalCode, hospital: r.hospital, address: r.address }, ctx, user, fileRegion);
                const { suggestion: _s, ...regionFields } = region;
                const ref = firestore.collection(PATIENTS_COLLECTION).doc();
                const base = stripUndefined({
                    recordType: 'patient',
                    fullName,
                    dateOfBirth: dob,
                    hospital: text(r.hospital, 200) || 'To be confirmed',
                    mrn: text(r.mrn, 60) || undefined,
                    diagnosis: text(r.diagnosis, 120) || 'Sickle Cell Disease',
                    contactInfo: { email, phone: text(r.phone, 40), address },
                    emergencyContacts: [],
                    preferredCommunication: email ? 'email' : 'call',
                    consentStatus: r.consentOnFile ? 'on_file' : 'not_obtained',
                    caseStatus: 'active',
                    needs: [],
                    alerts: [],
                    notes: text(r.notes, 2000) || undefined,
                    referral: text(r.referralSource) ? { notes: `Referral source: ${text(r.referralSource, 200)}` } : undefined,
                    intakeCity: text(r.city, 80) || undefined,
                    postalPrefix: postalPrefix(r.postalCode) || undefined,
                    ...regionFields,
                    importBatchId: batchId,
                    createdAt: FieldValue.serverTimestamp(),
                    updatedAt: FieldValue.serverTimestamp(),
                    createdBy: user.email,
                    createdByUid: user.uid,
                } as Record<string, unknown>);
                const rels: PatientRelationship[] = [];
                const g = r.guardian;
                if (g && normalizeName(text(g.fullName, 200))) {
                    const relType = (RELATIONSHIP_TYPES as readonly string[]).includes(g.relationship) ? g.relationship as RelationshipType : 'parent';
                    const gRef = firestore.collection(PATIENTS_COLLECTION).doc();
                    const gEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(g.email)) ? text(g.email).toLowerCase() : '';
                    batch.set(gRef, stripUndefined({
                        recordType: 'caregiver',
                        fullName: normalizeName(text(g.fullName, 200)),
                        hospital: base.hospital,
                        contactInfo: { email: gEmail, phone: text(g.phone, 40), address },
                        emergencyContacts: [],
                        preferredCommunication: gEmail ? 'email' : 'call',
                        consentStatus: base.consentStatus,
                        caseStatus: 'active',
                        needs: [],
                        alerts: [],
                        region: regionFields.region,
                        regionSource: regionFields.region !== 'Unknown' ? 'household' : undefined,
                        regionNeedsReview: regionFields.regionNeedsReview,
                        relationships: [{ patientId: ref.id, type: INVERSE_RELATIONSHIP[relType] }],
                        importBatchId: batchId,
                        createdAt: FieldValue.serverTimestamp(),
                        updatedAt: FieldValue.serverTimestamp(),
                        createdBy: user.email,
                        createdByUid: user.uid,
                    } as Record<string, unknown>));
                    ops += 1;
                    rels.push({ patientId: gRef.id, type: relType });
                    // A child's contact details are usually the parent's.
                    if (!email && !text(r.phone)) base.contactInfo = { email: gEmail, phone: text(g.phone, 40), address };
                }
                if (rels.length) base.relationships = rels;
                const doc = interactionDoc(r, ref.id);
                if (doc) {
                    base.lastInteraction = { date: doc.date, type: doc.type, summary: String(doc.notes).substring(0, 100) };
                    if (doc.followUpDate) base.nextFollowUpDate = doc.followUpDate;
                    batch.set(firestore.collection(INTERACTIONS_COLLECTION).doc(), doc);
                    ops += 1; interactions += 1;
                }
                batch.set(ref, base);
                ops += 1; created += 1; touched.push(ref.id);
            }
            if (ops >= 400) await flush();
        }
        await flush();
        // Existing people may already have newer interactions; recompute their summary.
        for (const id of [...new Set(refreshAfter)]) await refreshLastInteraction(firestore, id);
        await logPatientAudit(user, 'patient.import', { patientIds: touched.slice(0, 500), count: touched.length, meta: { batchId, created, updated, skipped, interactions, ...(fileRegion && user.isSuperAdmin ? { region: fileRegion } : {}) } });
        revalidatePath('/patients');
        return { success: true, created, updated, skipped, interactions, batchId };
    } catch (error) {
        return { success: false, created: 0, updated: 0, skipped: 0, error: error instanceof Error ? error.message : 'Import failed' };
    }
}

// --- Reports workspace ---

async function loadReportData(user: PatientActor, filters: ReportFilters): Promise<ReportResult> {
    const firestore = getAdminFirestore();
    const patients = await loadAccessiblePatients(user);
    const ids = new Set(patients.map(p => p.id as string));
    // Pad by a day each side for time zones; buildReport applies the exact window.
    const start = new Date(`${filters.from}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - 1);
    const end = new Date(`${filters.to}T23:59:59Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    const snap = await firestore.collection(INTERACTIONS_COLLECTION).where('date', '>=', start).where('date', '<=', end).get();
    const interactions = snap.docs
        .map(d => ({ id: d.id, ...convertDates(d.data()) } as PatientInteraction))
        .filter(i => ids.has(i.patientId));
    return buildReport(patients, interactions, filters);
}

function cleanReportFilters(f: ReportFilters): ReportFilters {
    const day = (v: string, fallback: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : fallback);
    const today = toDateInput(new Date());
    return {
        from: day(f.from, '2000-01-01'),
        to: day(f.to, today),
        hospitals: (f.hospitals || []).map(String).slice(0, 100),
        regions: (f.regions || []).map(String).slice(0, 50),
        statuses: (f.statuses || []).map(String).slice(0, 10),
        ageGroup: f.ageGroup === 'paediatric' || f.ageGroup === 'adult' ? f.ageGroup : 'all',
        includeCaregivers: Boolean(f.includeCaregivers),
        onlyContacted: Boolean(f.onlyContacted),
        deidentify: Boolean(f.deidentify),
        columns: (f.columns || []).filter(c => REPORT_COLUMNS.some(rc => rc.key === c)),
    };
}

/** Live preview for the reports workspace. Nothing leaves the platform. */
export async function runPatientReport(filters: ReportFilters): Promise<{ success: boolean; data?: ReportResult; error?: string }> {
    try {
        const user = await getCurrentUser();
        return { success: true, data: await loadReportData(user, cleanReportFilters(filters)) };
    } catch (error) {
        console.error('Error running report:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to run report' };
    }
}

/** Download a report as CSV or PDF. Recorded in the audit log. */
export async function exportPatientReport(
    filters: ReportFilters,
    format: 'csv' | 'pdf',
    title: string,
    filtersSummary: string
): Promise<{ success: boolean; data?: string; filename?: string; error?: string }> {
    try {
        const user = await getCurrentUser();
        const clean = cleanReportFilters(filters);
        const report = await loadReportData(user, clean);
        const safeTitle = (title || 'Patient report').replace(/[^\w\s-]/g, '').trim().slice(0, 80) || 'Patient report';
        const stamp = `${clean.from}_to_${clean.to}`;
        await logPatientAudit(user, 'report.export', {
            count: report.rows.length,
            meta: { format, deidentified: clean.deidentify, from: clean.from, to: clean.to, columns: report.columns.join(',') },
        });
        if (format === 'csv') {
            const csv = toCsv(report.columns.map(reportColumnLabel), report.rows.map(r => report.columns.map(c => r.values[c] ?? '')));
            return { success: true, data: csv, filename: `${safeTitle} ${stamp}.csv` };
        }
        const bytes = await generatePatientReportPdf(report, { title: safeTitle, filtersSummary, generatedBy: user.email || 'SCAGO', deidentified: clean.deidentify });
        return { success: true, data: Buffer.from(bytes).toString('base64'), filename: `${safeTitle} ${stamp}.pdf` };
    } catch (error) {
        console.error('Error exporting report:', error instanceof Error ? error.message : error);
        return { success: false, error: error instanceof Error ? error.message : 'Failed to export report' };
    }
}
