import { z } from 'zod';

// Enums and Constants
// SCAGO region taxonomy — now configurable via config/regions in Firestore.
// These are the default regions used when config is empty (migration/fallback).
export const DEFAULT_REGIONS = ['GTA', 'Hamilton-Wentworth', 'East', 'West', 'North', 'Unknown'] as const;
/** @deprecated Use getRegions() from server actions. Kept for backward compat during migration. */
export const REGIONS = DEFAULT_REGIONS;

/** Display label for the "Unknown" region in the UI (stored value remains "Unknown"). */
export const REGION_DISPLAY_UNKNOWN = 'Not assigned region';

/** Returns the user-facing label for a region (e.g. "Unknown" → "Not assigned region"). */
export function getRegionDisplayLabel(region: string): string {
    return region === 'Unknown' ? REGION_DISPLAY_UNKNOWN : region;
}

/** Returns region display label; when region is Unknown and intake city is set, appends it e.g. "Not assigned region (Toronto)". */
export function getRegionDisplayWithCity(
    region: string,
    intakeCity?: string | null
): string {
    const label = getRegionDisplayLabel(region);
    if (region === 'Unknown' && intakeCity?.trim()) return `${label} (${intakeCity.trim()})`;
    return label;
}
export const CLINIC_TYPES = ['adult', 'paediatric'] as const;
export const COMMUNICATION_METHODS = ['text', 'call', 'email'] as const;
export const CONSENT_STATUSES = ['on_file', 'not_obtained', 'withdrawn', 'expired'] as const;
export const CASE_STATUSES = ['active', 'inactive', 'closed', 'deceased'] as const;
export const INTERACTION_TYPES = [
    'phone_call',
    'email',
    'follow_up',
    'event_support',
    'crisis_support',
    'er_visit',
    'inpatient_support',
    'outpatient_support',
    'admission_support',
    'routine_clinic_visit',
    'other'
] as const;

export const SUPPORT_TYPES = [
    'Advocacy support',
    'Info about SCAGO and services',
    'Psychosocial support',
    'Employment support',
    'Immigration or legal support',
    'Connection to financial supports/benefits',
    'Social prescribing (basic needs food, clothing, housing)',
    'System navigation',
    'Resource navigation',
    'Other'
] as const;

export const DOCUMENT_TYPES = ['consent_form', 'hospital_card', 'letter', 'referral', 'other'] as const;

export const PATIENT_NEEDS = [
    'housing',
    'school_accommodations',
    'financial_support',
    'transportation',
    'mental_health_support',
    'medical_equipment',
    'home_care',
    'respite_care',
    'peer_support',
    'advocacy',
    'legal_support',
    'employment_support',
    'pain_management',
    'er_support',
    'odsp_income_support',
    'food_security',
] as const;

export const FREQUENCIES = ['never', 'rarely', 'monthly', 'weekly', 'daily'] as const;

/**
 * A record is either a patient (living with SCD) or a caregiver (a parent,
 * guardian or family member who is in the directory because of a patient).
 * Caregivers are never counted as patients in reports.
 */
export const RECORD_TYPES = ['patient', 'caregiver'] as const;
export type RecordType = typeof RECORD_TYPES[number];

/**
 * How one record relates to another, read as "<other record> is my <type>".
 * Stored on both records (with the inverse on the other side).
 */
export const RELATIONSHIP_TYPES = [
    'parent',
    'guardian',
    'child',
    'ward',
    'sibling',
    'spouse_partner',
    'grandparent',
    'grandchild',
    'other_family',
    'caregiver',
    'cared_for',
] as const;
export type RelationshipType = typeof RELATIONSHIP_TYPES[number];

/** Where a patient's region came from (shown so staff know how sure it is). */
export const REGION_SOURCES = ['intake_city', 'postal_code', 'hospital', 'household', 'manual', 'import', 'admin_review'] as const;
export type RegionSource = typeof REGION_SOURCES[number];

export const relationshipSchema = z.object({
    patientId: z.string().min(1),
    type: z.enum(RELATIONSHIP_TYPES),
});
export type PatientRelationship = z.infer<typeof relationshipSchema>;

// Emergency Contact Schema
export const emergencyContactSchema = z.object({
    name: z.string().min(1, 'Name is required'),
    relationship: z.string().min(1, 'Relationship is required'),
    phone: z.string().min(1, 'Phone is required'),
    email: z.string().email().optional().or(z.literal('')),
    isPrimary: z.boolean().default(false),
});

export type EmergencyContact = z.infer<typeof emergencyContactSchema>;

// Alert Schema
export const alertSchema = z.object({
    type: z.enum(['missing_consent', 'overdue_followup', 'custom']),
    message: z.string(),
    severity: z.enum(['low', 'medium', 'high']),
    createdAt: z.date(),
});

export type Alert = z.infer<typeof alertSchema>;

// Patient Schema
export const patientSchema = z.object({
    id: z.string().optional(),
    /** 'caregiver' records sit in the directory for a patient; undefined means 'patient'. */
    recordType: z.enum(RECORD_TYPES).optional(),
    fullName: z.string().trim().min(1, 'Full name is required'),
    /** Optional so we never invent one; patients are asked for it in the forms. */
    dateOfBirth: z.coerce.date().optional(),
    hospital: z.string().min(1, 'Hospital is required'),
    clinicType: z.enum(CLINIC_TYPES).optional(),
    mrn: z.string().optional(),
    region: z.string().min(1, 'Region is required'),
    regionSource: z.enum(REGION_SOURCES).optional(),
    /** True while the region is a guess (or unknown) waiting for an admin to confirm. */
    regionNeedsReview: z.boolean().optional(),
    /** Forward sortation area (first 3 characters of the postal code) used for region matching. */
    postalPrefix: z.string().max(3).optional(),
    diagnosis: z.string().optional(),
    contactInfo: z.object({
        email: z.string().email().optional().or(z.literal('')),
        phone: z.string().optional(),
        address: z.string().optional(),
    }),
    guardianContact: z.object({
        name: z.string().optional(),
        relation: z.string().optional(),
        contactInfo: z.object({
            email: z.string().email().optional().or(z.literal('')),
            phone: z.string().optional(),
        }).optional(),
        isAdult: z.boolean().default(true), // To track if patient is adult or child
    }).optional(),
    emergencyContacts: z.array(emergencyContactSchema).default([]),
    preferredCommunication: z.enum(COMMUNICATION_METHODS),
    consentStatus: z.enum(CONSENT_STATUSES),
    consentDate: z.coerce.date().optional(),
    referral: z.object({
        name: z.string().optional(),
        role: z.string().optional(),
        hospital: z.string().optional(),
        date: z.coerce.date().optional(),
        notes: z.string().optional(),
    }).optional(),
    caseStatus: z.enum(CASE_STATUSES).default('active'),
    needs: z.array(z.string()).default([]),
    painCrisisFrequency: z.string().optional(), // Could use FREQUENCIES enum
    erUsageFrequency: z.string().optional(),   // Could use FREQUENCIES enum
    notes: z.string().optional(),
    relationships: z.array(relationshipSchema).optional(),
    /** Follow-up date from the most recent interaction, if one was set. */
    nextFollowUpDate: z.coerce.date().optional(),
    lastInteraction: z.object({
        date: z.coerce.date(),
        type: z.string(),
        summary: z.string(),
    }).optional(),
    alerts: z.array(alertSchema).default([]),
    supportProvided: z.object({
        letters: z.number().default(0),
        calls: z.number().default(0),
        resources: z.array(z.string()).default([]),
    }).optional(),
    createdAt: z.date().optional(),
    updatedAt: z.date().optional(),
    createdBy: z.string().optional(),
    createdByUid: z.string().optional(),
    // Intake linkage – when patient was created from consent form submission
    sourceSubmissionId: z.string().optional(),
    sourceSurveyId: z.string().optional(),
    /** City as entered/selected on the intake consent form (kept when region resolves to Unknown). */
    intakeCity: z.string().optional(),
    /** @deprecated Use intakeCity. Kept for backward compat. */
    intakeRegionResolution: z.string().optional(),
    intakeCandidateKey: z.string().optional(),
    /** Set on records created by a CSV import, so a batch can be traced. */
    importBatchId: z.string().optional(),
});

export type Patient = z.infer<typeof patientSchema>;

/**
 * Patients need a diagnosis; caregivers do not. Date of birth is optional so a
 * coordinator can add someone with just a name and email, then send them the
 * consent form to collect the rest (it is shown as missing, never invented).
 */
export const patientFormSchema = patientSchema.superRefine((p, ctx) => {
    if (p.recordType === 'caregiver') return;
    if (p.dateOfBirth && Number.isNaN(new Date(p.dateOfBirth).getTime())) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['dateOfBirth'], message: 'Enter a valid date of birth' });
    }
    if (!p.diagnosis || !p.diagnosis.trim()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['diagnosis'], message: 'Diagnosis is required' });
    }
});

export function isCaregiver(p: Pick<Patient, 'recordType'>): boolean {
    return p.recordType === 'caregiver';
}

/** Age in whole years on `at`, or null when the date of birth is missing/invalid. */
export function ageInYears(dateOfBirth: Date | string | undefined | null, at: Date = new Date()): number | null {
    if (!dateOfBirth) return null;
    const dob = new Date(dateOfBirth);
    if (Number.isNaN(dob.getTime())) return null;
    let age = at.getFullYear() - dob.getFullYear();
    const m = at.getMonth() - dob.getMonth();
    if (m < 0 || (m === 0 && at.getDate() < dob.getDate())) age -= 1;
    return age;
}

// Interaction Schema
export const interactionSchema = z.object({
    id: z.string().optional(),
    patientId: z.string(),
    date: z.coerce.date(),
    type: z.enum(INTERACTION_TYPES),
    category: z.string().optional(), // e.g. 'Hemoglobinopathy Clinic', 'ER', etc.
    supportTypes: z.array(z.string()).default([]),
    notes: z.string().min(1, 'Notes are required'),
    outcome: z.string().optional(),
    /** When the coordinator plans to follow up; drives the "Follow-ups due" view. */
    followUpDate: z.coerce.date().optional(),
    createdBy: z.string().optional(),
    createdAt: z.date().optional(),
});

export type PatientInteraction = z.infer<typeof interactionSchema>;

// Document Schema
export const patientDocumentSchema = z.object({
    id: z.string().optional(),
    patientId: z.string(),
    type: z.enum(DOCUMENT_TYPES),
    /** Not stored for uploads any more; files open through a short-lived link (getDocumentLink). */
    url: z.string().optional(),
    path: z.string(),
    fileName: z.string(),
    uploadedAt: z.date(),
    uploadedBy: z.string(),
});

export type PatientDocument = z.infer<typeof patientDocumentSchema>;
