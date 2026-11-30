/**
 * Linked records (households): relationship labels, their inverses, and how
 * the directory nests people under a parent or guardian. Pure functions.
 *
 * A link is stored on both records. On record A, `{ patientId: B, type: 'child' }`
 * reads "B is A's child"; record B then holds `{ patientId: A, type: 'parent' }`.
 */
import type { Patient, PatientRelationship, RelationshipType } from '@/types/patient';

export const RELATIONSHIP_LABELS: Record<RelationshipType, string> = {
    parent: 'Parent',
    guardian: 'Guardian',
    child: 'Child',
    ward: 'In their care',
    sibling: 'Sibling',
    spouse_partner: 'Spouse / partner',
    grandparent: 'Grandparent',
    grandchild: 'Grandchild',
    other_family: 'Other family',
    caregiver: 'Caregiver',
    cared_for: 'Cared for',
};

export const INVERSE_RELATIONSHIP: Record<RelationshipType, RelationshipType> = {
    parent: 'child',
    guardian: 'ward',
    child: 'parent',
    ward: 'guardian',
    sibling: 'sibling',
    spouse_partner: 'spouse_partner',
    grandparent: 'grandchild',
    grandchild: 'grandparent',
    other_family: 'other_family',
    caregiver: 'cared_for',
    cared_for: 'caregiver',
};

/**
 * The choices offered when linking "<other person> is this person's ___",
 * in the order coordinators reach for them.
 */
export const RELATIONSHIP_CHOICES: RelationshipType[] = [
    'child', 'parent', 'guardian', 'ward', 'sibling', 'spouse_partner', 'grandparent', 'grandchild', 'caregiver', 'cared_for', 'other_family',
];

export function relationshipLabel(type: RelationshipType): string {
    return RELATIONSHIP_LABELS[type] || type;
}

/**
 * Add or replace the link to `otherId` in a relationship list (one link per
 * pair of records), returning a new list.
 */
export function upsertRelationship(list: PatientRelationship[] | undefined, otherId: string, type: RelationshipType): PatientRelationship[] {
    return [...(list || []).filter(r => r.patientId !== otherId), { patientId: otherId, type }];
}

export function removeRelationship(list: PatientRelationship[] | undefined, otherId: string): PatientRelationship[] {
    return (list || []).filter(r => r.patientId !== otherId);
}

/** Relationship types where the linked person looks after this one (shown first). */
const CARER_TYPES = new Set<RelationshipType>(['parent', 'guardian', 'caregiver', 'grandparent']);

/**
 * Someone we provide services to (a row of their own in the directory):
 * every patient, plus any caregiver we have started supporting directly
 * (i.e. who has interactions logged against them).
 */
export function isServiceRecipient(p: Patient): boolean {
    return p.recordType !== 'caregiver' || Boolean(p.lastInteraction);
}

export interface DirectoryNode {
    patient: Patient;
    /** Linked people shown under this row: guardians/caregivers first, then other family. */
    linked: Array<{ patient: Patient; type: RelationshipType }>;
}

/**
 * Arrange records for the patient-centric directory: one row per person we
 * support, with their guardians, caregivers and family listed underneath.
 * Guardian-only records (not supported directly) appear only under the
 * patients they are linked to; one linked to nobody visible still gets its own
 * row so it is never lost. A guardian of two children appears under both.
 * Links to records the viewer cannot see are ignored.
 */
export function buildDirectoryTree(patients: Patient[]): DirectoryNode[] {
    const byId = new Map(patients.filter(p => p.id).map(p => [p.id as string, p]));
    const shownUnderSomeone = new Set<string>();

    const nodes: DirectoryNode[] = [];
    for (const patient of byId.values()) {
        if (!isServiceRecipient(patient)) continue;
        const linked = (patient.relationships || [])
            .filter(r => r.patientId !== patient.id && byId.has(r.patientId))
            .map(r => ({ patient: byId.get(r.patientId) as Patient, type: r.type }))
            .sort((a, b) => {
                const carerA = CARER_TYPES.has(a.type) ? 0 : 1;
                const carerB = CARER_TYPES.has(b.type) ? 0 : 1;
                return carerA - carerB || a.patient.fullName.localeCompare(b.patient.fullName);
            });
        linked.forEach(l => shownUnderSomeone.add(l.patient.id as string));
        nodes.push({ patient, linked });
    }
    for (const patient of byId.values()) {
        if (isServiceRecipient(patient) || shownUnderSomeone.has(patient.id as string)) continue;
        nodes.push({
            patient,
            linked: (patient.relationships || [])
                .filter(r => byId.has(r.patientId))
                .map(r => ({ patient: byId.get(r.patientId) as Patient, type: r.type })),
        });
    }
    return nodes;
}

/** Keep a row when the person or anyone listed under them matches, so searching a parent's name finds the child. */
export function filterTree(nodes: DirectoryNode[], matches: (p: Patient) => boolean): DirectoryNode[] {
    return nodes.filter(node => matches(node.patient) || node.linked.some(l => matches(l.patient)));
}
