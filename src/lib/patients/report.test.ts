import { describe, expect, it } from 'vitest';
import type { Patient, PatientInteraction } from '@/types/patient';
import { buildReport, DEFAULT_COLUMNS, type ReportFilters } from './report';

const p = (id: string, extra: Partial<Patient> = {}) => ({
    id, fullName: `Person ${id}`, hospital: 'SickKids', region: 'GTA', caseStatus: 'active', consentStatus: 'on_file',
    contactInfo: { email: `${id}@x.org` }, needs: [], ...extra,
}) as Patient;
const i = (patientId: string, date: string, supportTypes: string[] = []) => ({ patientId, date: new Date(`${date}T12:00:00`), type: 'phone_call', supportTypes, notes: 'n' }) as unknown as PatientInteraction;

const base: ReportFilters = {
    from: '2026-01-01', to: '2026-03-31', hospitals: [], regions: [], statuses: [], ageGroup: 'all',
    includeCaregivers: false, onlyContacted: false, deidentify: false, columns: [...DEFAULT_COLUMNS, 'email'],
};

describe('buildReport', () => {
    const patients = [p('a'), p('b', { hospital: 'CHEO', region: 'Ottawa' }), p('c', { recordType: 'caregiver' })];
    const interactions = [i('a', '2026-01-10', ['Advocacy']), i('a', '2026-02-10', ['Advocacy', 'Psychosocial']), i('b', '2025-12-31'), i('c', '2026-01-05')];

    it('counts interactions only inside the window and leaves caregivers out', () => {
        const r = buildReport(patients, interactions, base);
        expect(r.totals).toMatchObject({ people: 2, contacted: 1, interactions: 2 });
        expect(r.bySupportType[0]).toEqual({ label: 'Advocacy', count: 2 });
        expect(r.byMonth.map(m => m.label)).toEqual(['2026-01', '2026-02']);
    });

    it('filters by hospital and only-contacted', () => {
        expect(buildReport(patients, interactions, { ...base, hospitals: ['CHEO'] }).rows).toHaveLength(1);
        expect(buildReport(patients, interactions, { ...base, onlyContacted: true }).rows.map(r => r.id)).toEqual(['a']);
    });

    it('de-identifies names and drops contact columns', () => {
        const r = buildReport(patients, interactions, { ...base, deidentify: true });
        expect(r.columns).not.toContain('email');
        expect(String(r.rows[0].values.name)).toMatch(/^PA-\d{4}$/);
    });
});
