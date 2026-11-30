/**
 * Forms sent to a person from their profile ("Send a form").
 *
 * A request is a random, unguessable token tied to one patient and one form.
 * The link we send is the normal public form URL plus `?r=<token>`; when that
 * form is submitted, the response is linked back to the patient. Server-only:
 * uses the Admin SDK. The token never reveals who the patient is.
 */
import { randomBytes } from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminFirestore } from '@/lib/firebase-admin';
import { normalizeName, nameSimilarity } from '@/lib/patients/name-utils';
import { postalPrefix } from '@/lib/patients/region-suggest';
import { isPlaceholderDob } from '@/lib/patients/dates';

export const FORM_REQUESTS_COLLECTION = 'patient_form_requests';
export const FORM_REQUEST_TTL_DAYS = 45;
const TOKEN_PATTERN = /^[a-f0-9]{48}$/;

export interface FormRequestRecord {
    id: string;
    patientId: string;
    surveyId: string;
    surveyTitle: string;
    /** Where it was sent ('' when the coordinator copied the link instead). */
    sentTo: string;
    channel: 'email' | 'link';
    status: 'sent' | 'completed' | 'cancelled';
    createdAt: Date;
    createdBy: string;
    expiresAt: Date;
    completedAt?: Date;
    submissionId?: string;
    /** Profile fields filled in from the response (names only). */
    appliedFields?: string[];
}

export function newRequestToken(): string {
    return randomBytes(24).toString('hex');
}

export function isRequestToken(value: unknown): value is string {
    return typeof value === 'string' && TOKEN_PATTERN.test(value);
}

function toDate(value: unknown): Date | undefined {
    if (!value) return undefined;
    if (value instanceof Date) return value;
    const maybe = value as { toDate?: () => Date };
    if (typeof maybe.toDate === 'function') return maybe.toDate();
    const d = new Date(value as string);
    return Number.isNaN(d.getTime()) ? undefined : d;
}

export function recordFromDoc(id: string, data: Record<string, unknown>): FormRequestRecord {
    return {
        id,
        patientId: String(data.patientId || ''),
        surveyId: String(data.surveyId || ''),
        surveyTitle: String(data.surveyTitle || 'Form'),
        sentTo: String(data.sentTo || ''),
        channel: data.channel === 'email' ? 'email' : 'link',
        status: data.status === 'completed' ? 'completed' : data.status === 'cancelled' ? 'cancelled' : 'sent',
        createdAt: toDate(data.createdAt) || new Date(0),
        createdBy: String(data.createdBy || ''),
        expiresAt: toDate(data.expiresAt) || new Date(0),
        completedAt: toDate(data.completedAt),
        submissionId: data.submissionId ? String(data.submissionId) : undefined,
        appliedFields: Array.isArray(data.appliedFields) ? data.appliedFields.map(String) : undefined,
    };
}

/** Is this form a consent/intake form (so a response can fill in the profile)? */
export function isConsentForm(survey: Record<string, unknown>): boolean {
    const text = JSON.stringify(survey.sections || []);
    return /"(digitalSignature|scdConnection)"/.test(text);
}

function str(v: unknown): string {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object' && v !== null && 'selection' in v) {
        const o = v as { selection?: string; other?: string };
        return (o.selection === 'other' ? o.other : o.selection) || '';
    }
    return String(v).trim();
}

/**
 * Profile fields a consent response can fill in. Only fills what is blank on
 * the profile (never overwrites what a coordinator entered), except consent
 * status, which a signed consent form sets to "on file".
 */
export function profileUpdatesFromConsent(patient: Record<string, any>, answers: Record<string, any>): { updates: Record<string, unknown>; applied: string[] } {
    const updates: Record<string, unknown> = {};
    const applied: string[] = [];
    const contact = { ...(patient.contactInfo || {}) };
    let contactChanged = false;

    const phone = str(answers.phone);
    if (phone && !contact.phone) { contact.phone = phone; contactChanged = true; applied.push('phone'); }
    const email = str(answers.email);
    if (email && !contact.email) { contact.email = email; contactChanged = true; applied.push('email'); }
    const street = str(answers.streetAddress);
    const city = str(answers.city);
    const postal = str(answers.postalCode).toUpperCase();
    if (!contact.address && (street || city || postal)) {
        contact.address = [street, city, postal].filter(Boolean).join(', ');
        contactChanged = true;
        applied.push('address');
    }
    if (contactChanged) updates.contactInfo = contact;
    if (city && !patient.intakeCity) { updates.intakeCity = city; applied.push('city'); }
    const fsa = postalPrefix(postal);
    if (fsa && !patient.postalPrefix) { updates.postalPrefix = fsa; applied.push('postal code'); }

    // Date of birth: from the "individual" block whose name matches this person.
    const name = normalizeName(String(patient.fullName || ''));
    const currentDob = toDate(patient.dateOfBirth);
    if (!currentDob || isPlaceholderDob(currentDob, Boolean(patient.sourceSubmissionId))) {
        let best = 0;
        let dob = '';
        for (const i of [1, 2, 3]) {
            const n = str(answers[`individual${i}Name`]);
            const d = str(answers[`individual${i}DOB`]).slice(0, 10);
            if (!n || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
            const score = nameSimilarity(n, name);
            if (score >= 0.85 && score > best) { best = score; dob = d; }
        }
        if (dob) { updates.dateOfBirth = new Date(`${dob}T12:00:00`); applied.push('date of birth'); }
    }

    if (patient.consentStatus !== 'on_file' && (answers.digitalSignature || answers.signatureDate)) {
        updates.consentStatus = 'on_file';
        const signed = str(answers.signatureDate).slice(0, 10);
        updates.consentDate = /^\d{4}-\d{2}-\d{2}$/.test(signed) ? new Date(`${signed}T12:00:00`) : new Date();
        applied.push('consent');
    }
    return { updates, applied };
}

/**
 * Called after a public form submission is saved. If it carries a valid
 * request token for this form, mark the request complete, tag the submission
 * with the patient, and (for consent forms) fill in blank profile fields.
 * Never throws: a bad or stale token just means the response is not linked.
 */
export async function completeFormRequest(token: unknown, surveyId: string, submissionId: string, answers: Record<string, any>): Promise<void> {
    if (!isRequestToken(token)) return;
    try {
        const db = getAdminFirestore();
        const reqRef = db.collection(FORM_REQUESTS_COLLECTION).doc(token);
        await db.runTransaction(async (tx) => {
            const snap = await tx.get(reqRef);
            if (!snap.exists) return;
            const req = recordFromDoc(snap.id, snap.data() || {});
            if (req.surveyId !== surveyId || req.status !== 'sent' || req.expiresAt.getTime() < Date.now()) return;
            const patientRef = db.collection('patients').doc(req.patientId);
            const patientSnap = await tx.get(patientRef);
            if (!patientSnap.exists) return;
            const surveySnap = await tx.get(db.collection('surveys').doc(surveyId));
            let applied: string[] = [];
            if (surveySnap.exists && isConsentForm(surveySnap.data() || {})) {
                const result = profileUpdatesFromConsent(patientSnap.data() || {}, answers);
                applied = result.applied;
                if (applied.length) tx.update(patientRef, { ...result.updates, updatedAt: FieldValue.serverTimestamp(), updatedBy: 'form response' });
            }
            tx.update(reqRef, { status: 'completed', completedAt: FieldValue.serverTimestamp(), submissionId, appliedFields: applied });
            tx.update(db.collection('surveys').doc(surveyId).collection('submissions').doc(submissionId), {
                linkedPatientId: req.patientId,
                formRequestId: token,
            });
        });
    } catch (error) {
        console.error('[completeFormRequest] Could not link response:', error instanceof Error ? error.message : error);
    }
}
