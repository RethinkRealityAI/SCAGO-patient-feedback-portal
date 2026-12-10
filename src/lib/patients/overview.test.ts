import { describe, expect, it } from 'vitest';
import { buildOverview, changeLabel, overviewWindow, type ActivityPoint } from './overview';
import type { Patient } from '@/types/patient';

const today = new Date(2026, 11, 10, 12);

function person(id: string, extra: Partial<Patient> = {}): Patient {
    return {
        id, fullName: id, hospital: 'SickKids', region: 'Hamilton-Wentworth', preferredCommunication: 'email',
        consentStatus: 'not_obtained', caseStatus: 'active', needs: [], alerts: [], emergencyContacts: [],
        ...extra,
    } as Patient;
}

describe('overviewWindow', () => {
    it('ends today and spans the requested days', () => {
        expect(overviewWindow('30d', today)).toEqual({ from: '2026-11-11', to: '2026-12-10', days: 30 });
    });
});

describe('buildOverview', () => {
    const patients = [
        person('a', { consentStatus: 'on_file', dateOfBirth: new Date(2015, 0, 1), createdAt: new Date(2026, 11, 1) }),
        person('b', { dateOfBirth: new Date(1990, 0, 1), region: 'GTA' }),
        person('c', { recordType: 'caregiver' }), // not supported: no interactions
    ];
    const activity: ActivityPoint[] = [
        { date: '2026-12-09', patientId: 'a', type: 'phone_call', supportTypes: ['Advocacy support'] },
        { date: '2026-12-05', patientId: 'a', type: 'phone_call', supportTypes: ['Advocacy support', 'System navigation'] },
        { date: '2026-11-20', patientId: 'b', type: 'er_visit', supportTypes: [] },
        { date: '2026-10-20', patientId: 'b', type: 'er_visit', supportTypes: [] }, // previous window
        { date: '2026-12-08', patientId: 'zzz', type: 'phone_call', supportTypes: [] }, // not visible
    ];
    const o = buildOverview(patients, activity, '30d', today);

    it('counts only people we support and interactions in the window', () => {
        expect(o.people).toBe(2);
        expect(o.interactions).toBe(3);
        expect(o.previousInteractions).toBe(1);
        expect(o.reached).toBe(2);
        expect(o.newPeople).toBe(1);
        expect(o.consentOnFile).toBe(1);
    });

    it('builds a daily series that sums to the window total', () => {
        expect(o.series).toHaveLength(30);
        expect(o.series.reduce((n, s) => n + s.interactions, 0)).toBe(3);
    });

    it('tallies support types, interaction types, ages and regions', () => {
        expect(o.supportTypes[0]).toMatchObject({ label: 'Advocacy support', count: 2 });
        expect(o.interactionTypes.map(s => s.label)).toEqual(['Phone call', 'ER visit']);
        expect(o.ages.map(a => a.key)).toEqual(['child', 'adult']);
        expect(o.regions).toHaveLength(2);
    });

    it('uses monthly buckets for 12 months', () => {
        const y = buildOverview(patients, activity, '12m', today);
        expect(y.series).toHaveLength(13);
        expect(y.series.at(-1)?.key).toBe('2026-12');
        expect(y.interactions).toBe(4);
    });
});

describe('changeLabel', () => {
    it('compares against the previous period', () => {
        expect(changeLabel(3, 2)).toEqual({ text: '+50%', direction: 'up' });
        expect(changeLabel(1, 2)).toEqual({ text: '-50%', direction: 'down' });
        expect(changeLabel(1, 0)).toBeNull();
    });
});
