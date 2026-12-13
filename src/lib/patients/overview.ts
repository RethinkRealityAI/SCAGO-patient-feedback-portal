/**
 * Patients overview: the figures and chart series on the Patients home page.
 * Pure functions over records the viewer may already see (region-scoped on
 * the server), so a regional coordinator's overview only ever covers their
 * own region.
 */
import type { Patient } from '@/types/patient';
import { ageFrom, toDateInput } from './dates';
import { isServiceRecipient } from './relationships';

/** One logged interaction, reduced to what the charts need (no notes). */
export interface ActivityPoint {
    /** YYYY-MM-DD */
    date: string;
    patientId: string;
    type: string;
    supportTypes: string[];
}

export type OverviewRange = '30d' | '90d' | '12m';

export const OVERVIEW_RANGES: Array<{ key: OverviewRange; label: string; short: string }> = [
    { key: '30d', label: 'Last 30 days', short: '30 days' },
    { key: '90d', label: 'Last 3 months', short: '3 months' },
    { key: '12m', label: 'Last 12 months', short: '12 months' },
];

export interface Slice { key: string; label: string; count: number }

export interface PatientOverviewData {
    from: string;
    to: string;
    people: number;
    active: number;
    interactions: number;
    /** Interactions in the window before this one, same length (for the trend). */
    previousInteractions: number;
    reached: number;
    newPeople: number;
    consentOnFile: number;
    consent: Slice[];
    ages: Slice[];
    caseStatus: Slice[];
    /** One point per day (30d) or week (90d) or month (12m). */
    series: Array<{ key: string; label: string; interactions: number; reached: number }>;
    supportTypes: Slice[];
    interactionTypes: Slice[];
    regions: Slice[];
    hospitals: Slice[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const CONSENT_LABELS: Record<string, string> = {
    on_file: 'On file', not_obtained: 'Not yet obtained', withdrawn: 'Withdrawn', expired: 'Expired',
};

export const STATUS_LABELS: Record<string, string> = {
    active: 'Active', inactive: 'Inactive', closed: 'Closed', deceased: 'Deceased',
};

export const INTERACTION_LABELS: Record<string, string> = {
    phone_call: 'Phone call', email: 'Email', follow_up: 'Follow-up', event_support: 'Event support', crisis_support: 'Crisis support',
    er_visit: 'ER visit', inpatient_support: 'Inpatient support', outpatient_support: 'Outpatient support',
    admission_support: 'Admission support', routine_clinic_visit: 'Routine clinic visit', other: 'Other',
};

export function prettyLabel(s: string): string {
    return s.replace(/_/g, ' ').replace(/\b\w/, c => c.toUpperCase());
}

function day(d: Date): string {
    return toDateInput(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12));
}

function addDays(d: Date, n: number): Date {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12);
    x.setDate(x.getDate() + n);
    return x;
}

/** Inclusive YYYY-MM-DD window ending today. */
export function overviewWindow(range: OverviewRange, today = new Date()): { from: string; to: string; days: number } {
    const days = range === '30d' ? 30 : range === '90d' ? 91 : 365;
    return { from: day(addDays(today, -(days - 1))), to: day(today), days };
}

function tally(entries: Array<[string, string]>, order?: string[]): Slice[] {
    const map = new Map<string, Slice>();
    for (const [key, label] of entries) {
        const s = map.get(key) || { key, label, count: 0 };
        s.count += 1;
        map.set(key, s);
    }
    const list = [...map.values()];
    if (order) return list.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    return list.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Buckets for the activity chart: days, weeks (starting Monday) or months. */
function buckets(range: OverviewRange, from: string, to: string): Array<{ key: string; label: string; start: string; end: string }> {
    const out: Array<{ key: string; label: string; start: string; end: string }> = [];
    const [fy, fm, fd] = from.split('-').map(Number);
    const start = new Date(fy, fm - 1, fd, 12);
    if (range === '12m') {
        const cur = new Date(start.getFullYear(), start.getMonth(), 1, 12);
        while (day(cur) <= to) {
            const end = new Date(cur.getFullYear(), cur.getMonth() + 1, 0, 12);
            out.push({ key: day(cur).slice(0, 7), label: `${MONTHS[cur.getMonth()]}${cur.getMonth() === 0 ? ` ${String(cur.getFullYear()).slice(2)}` : ''}`, start: day(cur), end: day(end) });
            cur.setMonth(cur.getMonth() + 1);
        }
        return out;
    }
    const step = range === '30d' ? 1 : 7;
    let cur = start;
    if (step === 7) cur = addDays(cur, -((cur.getDay() + 6) % 7));
    while (day(cur) <= to) {
        const end = addDays(cur, step - 1);
        out.push({ key: day(cur), label: `${MONTHS[cur.getMonth()]} ${cur.getDate()}`, start: day(cur), end: day(end) });
        cur = addDays(cur, step);
    }
    return out;
}

export function buildOverview(patients: Patient[], activity: ActivityPoint[], range: OverviewRange, today = new Date()): PatientOverviewData {
    const { from, to, days } = overviewWindow(range, today);
    const prevFrom = day(addDays(today, -(2 * days - 1)));
    const prevTo = day(addDays(today, -days));

    const people = patients.filter(isServiceRecipient);
    const ids = new Set(people.map(p => p.id as string));
    const mine = activity.filter(a => ids.has(a.patientId));
    const inWindow = mine.filter(a => a.date >= from && a.date <= to);
    const previous = mine.filter(a => a.date >= prevFrom && a.date <= prevTo);

    const series = buckets(range, from, to).map(b => {
        const hits = inWindow.filter(a => a.date >= b.start && a.date <= b.end);
        return { key: b.key, label: b.label, interactions: hits.length, reached: new Set(hits.map(h => h.patientId)).size };
    });

    const ageBand = (p: Patient): [string, string] => {
        const age = ageFrom(p.dateOfBirth);
        if (age === null || age < 0 || age > 120) return ['unknown', 'Not recorded'];
        if (age < 18) return ['child', 'Under 18'];
        if (age < 26) return ['youth', '18 to 25'];
        return ['adult', '26 and over'];
    };

    return {
        from,
        to,
        people: people.length,
        active: people.filter(p => p.caseStatus === 'active').length,
        interactions: inWindow.length,
        previousInteractions: previous.length,
        reached: new Set(inWindow.map(a => a.patientId)).size,
        newPeople: people.filter(p => { const d = toDateInput(p.createdAt); return Boolean(d) && d >= from && d <= to; }).length,
        consentOnFile: people.filter(p => p.consentStatus === 'on_file').length,
        consent: tally(people.map(p => [p.consentStatus || 'not_obtained', CONSENT_LABELS[p.consentStatus] || prettyLabel(p.consentStatus || 'not_obtained')]), Object.keys(CONSENT_LABELS)),
        ages: tally(people.map(ageBand), ['child', 'youth', 'adult', 'unknown']),
        caseStatus: tally(people.map(p => [p.caseStatus || 'active', STATUS_LABELS[p.caseStatus] || prettyLabel(p.caseStatus || 'active')]), Object.keys(STATUS_LABELS)),
        series,
        supportTypes: tally(inWindow.flatMap(a => (a.supportTypes || []).map(s => [s, s] as [string, string]))),
        interactionTypes: tally(inWindow.map(a => { const t = a.type || 'other'; return [t, INTERACTION_LABELS[t] || prettyLabel(t)]; })),
        regions: tally(people.map(p => { const r = p.region && p.region !== 'Unknown' ? p.region : 'Unknown'; return [r, r === 'Unknown' ? 'Not assigned' : r]; })),
        hospitals: tally(people.map(p => { const h = (p.hospital || '').trim(); return [h || '—', h || 'Not recorded']; })),
    };
}

/** "+12%" / "-5%" / null when there is nothing to compare against. */
export function changeLabel(current: number, previous: number): { text: string; direction: 'up' | 'down' | 'flat' } | null {
    if (previous === 0) return null;
    const pct = Math.round(((current - previous) / previous) * 100);
    if (pct === 0) return { text: 'No change', direction: 'flat' };
    return { text: `${pct > 0 ? '+' : ''}${pct}%`, direction: pct > 0 ? 'up' : 'down' };
}
