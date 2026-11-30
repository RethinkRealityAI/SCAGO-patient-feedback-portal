import { describe, expect, it } from 'vitest';
import type { Patient } from '@/types/patient';
import { buildDirectoryTree, filterTree, INVERSE_RELATIONSHIP, upsertRelationship } from './relationships';

function person(id: string, fullName: string, relationships: Patient['relationships'] = [], extra: Partial<Patient> = {}): Patient {
    return {
        id, fullName, relationships, hospital: 'H', region: 'GTA', contactInfo: {}, emergencyContacts: [],
        preferredCommunication: 'email', consentStatus: 'on_file', caseStatus: 'active', needs: [], alerts: [], ...extra,
    } as Patient;
}

describe('relationship inverses', () => {
    it('pairs every type with an inverse that maps back', () => {
        for (const [type, inverse] of Object.entries(INVERSE_RELATIONSHIP)) {
            expect(INVERSE_RELATIONSHIP[inverse]).toBe(type);
        }
    });
    it('keeps one link per pair', () => {
        const list = upsertRelationship([{ patientId: 'b', type: 'sibling' }], 'b', 'child');
        expect(list).toEqual([{ patientId: 'b', type: 'child' }]);
    });
});

describe('buildDirectoryTree (patient-centric)', () => {
    const mom = person('mom', 'Ada Mother', [{ patientId: 'k1', type: 'child' }, { patientId: 'k2', type: 'child' }], { recordType: 'caregiver' });
    const k1 = person('k1', 'Bo Kid', [{ patientId: 'mom', type: 'parent' }, { patientId: 'k2', type: 'sibling' }]);
    const k2 = person('k2', 'Cy Kid', [{ patientId: 'mom', type: 'parent' }, { patientId: 'k1', type: 'sibling' }]);
    const solo = person('solo', 'Solo Person');

    it('gives each patient a row with the guardian listed first underneath', () => {
        const tree = buildDirectoryTree([k1, k2, solo, mom]);
        expect(tree.map(n => n.patient.id).sort()).toEqual(['k1', 'k2', 'solo']);
        const bo = tree.find(n => n.patient.id === 'k1')!;
        expect(bo.linked.map(l => [l.patient.id, l.type])).toEqual([['mom', 'parent'], ['k2', 'sibling']]);
        // The guardian appears under both children.
        expect(tree.find(n => n.patient.id === 'k2')!.linked[0].patient.id).toBe('mom');
    });

    it('gives a caregiver their own row once we support them directly', () => {
        const supportedMom = { ...mom, lastInteraction: { date: new Date(), type: 'phone_call', summary: '' } } as Patient;
        const tree = buildDirectoryTree([k1, supportedMom]);
        expect(tree.map(n => n.patient.id).sort()).toEqual(['k1', 'mom']);
    });

    it('never loses an unlinked caregiver record', () => {
        const lonely = person('g', 'Gina Guardian', [], { recordType: 'caregiver' });
        expect(buildDirectoryTree([lonely]).map(n => n.patient.id)).toEqual(['g']);
    });

    it('ignores links to records the viewer cannot see', () => {
        const tree = buildDirectoryTree([k1]);
        expect(tree).toHaveLength(1);
        expect(tree[0].linked).toHaveLength(0);
    });

    it('finds a child when searching the parent name', () => {
        const tree = buildDirectoryTree([mom, k1, k2]);
        expect(filterTree(tree, p => p.fullName.startsWith('Ada')).map(n => n.patient.id).sort()).toEqual(['k1', 'k2']);
    });
});
