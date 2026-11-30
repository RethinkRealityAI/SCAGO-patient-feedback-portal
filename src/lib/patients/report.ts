/**
 * Patient reports: filters, summary figures and table rows. Pure functions;
 * the server loads the records and calls these, the screen previews them and
 * the exports (CSV / PDF) use the same output, so all three always agree.
 */
import type { Patient, PatientInteraction } from '@/types/patient';
import { ageFrom, toDateInput } from './dates';
import { isServiceRecipient } from './relationships';

export interface ReportFilters {
    /** Inclusive, YYYY-MM-DD. Interactions are counted in this window. */
    from: string;
    to: string;
    hospitals: string[];
    regions: string[];
    statuses: string[];
    ageGroup: 'all' | 'paediatric' | 'adult';
    /** Who appears as a row: people we support only, or caregivers too. */
    includeCaregivers: boolean;
    /** Only people with at least one interaction in the window. */
    onlyContacted: boolean;
    /** Replace names and contact details with initials and a reference number. */
    deidentify: boolean;
    columns: ReportColumn[];
}

export const REPORT_COLUMNS = [
    { key: 'name', label: 'Name' },
    { key: 'type', label: 'Type' },
    { key: 'age', label: 'Age' },
    { key: 'hospital', label: 'Hospital' },
    { key: 'region', label: 'Region' },
    { key: 'status', label: 'Status' },
    { key: 'consent', label: 'Consent' },
    { key: 'needs', label: 'Needs' },
    { key: 'interactions', label: 'Interactions in period' },
    { key: 'supportTypes', label: 'Support given in period' },
    { key: 'lastContact', label: 'Last contact' },
    { key: 'followUp', label: 'Next follow-up' },
    { key: 'linked', label: 'Linked family' },
    { key: 'email', label: 'Email' },
    { key: 'phone', label: 'Phone' },
] as const;
export type ReportColumn = typeof REPORT_COLUMNS[number]['key'];

export const DEFAULT_COLUMNS: ReportColumn[] = ['name', 'age', 'hospital', 'region', 'status', 'consent', 'interactions', 'supportTypes', 'lastContact'];
/** Columns that are never included in a de-identified report. */
const IDENTIFYING: ReportColumn[] = ['email', 'phone', 'linked'];

export interface ReportRow {
    id: string;
    values: Partial<Record<ReportColumn, string | number>>;
}

export interface CountItem { label: string; count: number }

export interface ReportResult {
    rangeLabel: string;
    totals: {
        people: number;
        contacted: number;
        interactions: number;
        newPeople: number;
        followUpsDue: number;
        consentMissing: number;
    };
    byHospital: CountItem[];
    byRegion: CountItem[];
    bySupportType: CountItem[];
    byInteractionType: CountItem[];
    byMonth: CountItem[];
    columns: ReportColumn[];
    rows: ReportRow[];
}

function inRange(value: unknown, from: string, to: string): boolean {
    const d = toDateInput(value);
    return Boolean(d) && d >= from && d <= to;
}

function tally(values: string[]): CountItem[] {
    const map = new Map<string, number>();
    values.forEach(v => map.set(v, (map.get(v) || 0) + 1));
    return [...map.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function initials(name: string): string {
    return name.split(/\s+/).filter(Boolean).map(w => w[0]?.toUpperCase()).join('').slice(0, 4);
}

const pretty = (s: string) => s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function describeRange(from: string, to: string): string {
    const f = (d: string) => { const [y, m, day] = d.split('-').map(Number); return `${MONTHS[m - 1]} ${day}, ${y}`; };
    return from && to ? `${f(from)} to ${f(to)}` : 'All time';
}

export function buildReport(patients: Patient[], interactions: PatientInteraction[], filters: ReportFilters, today = toDateInput(new Date())): ReportResult {
    const people = patients.filter(p => {
        if (!filters.includeCaregivers && !isServiceRecipient(p)) return false;
        if (filters.hospitals.length && !filters.hospitals.includes(p.hospital)) return false;
        if (filters.regions.length && !filters.regions.includes(p.region || 'Unknown')) return false;
        if (filters.statuses.length && !filters.statuses.includes(p.caseStatus)) return false;
        if (filters.ageGroup !== 'all') {
            const age = ageFrom(p.dateOfBirth);
            if (age === null) return false;
            if (filters.ageGroup === 'paediatric' && age >= 18) return false;
            if (filters.ageGroup === 'adult' && age < 18) return false;
        }
        return true;
    });
    const ids = new Set(people.map(p => p.id as string));
    const periodInteractions = interactions.filter(i => ids.has(i.patientId) && inRange(i.date, filters.from, filters.to));
    const byPerson = new Map<string, PatientInteraction[]>();
    periodInteractions.forEach(i => byPerson.set(i.patientId, [...(byPerson.get(i.patientId) || []), i]));
    const shown = filters.onlyContacted ? people.filter(p => byPerson.has(p.id as string)) : people;
    const byId = new Map(patients.map(p => [p.id as string, p]));

    const columns = (filters.columns.length ? filters.columns : DEFAULT_COLUMNS).filter(c => !(filters.deidentify && IDENTIFYING.includes(c)));
    const rows: ReportRow[] = shown
        .slice()
        .sort((a, b) => a.fullName.localeCompare(b.fullName))
        .map((p, index) => {
            const mine = byPerson.get(p.id as string) || [];
            const age = ageFrom(p.dateOfBirth);
            const support = [...new Set(mine.flatMap(i => i.supportTypes || []))];
            const all: Record<ReportColumn, string | number> = {
                name: filters.deidentify ? `${initials(p.fullName)}-${String(index + 1).padStart(4, '0')}` : p.fullName,
                type: p.recordType === 'caregiver' ? 'Caregiver' : 'Patient',
                age: age === null ? '' : filters.deidentify ? (age < 18 ? 'Under 18' : '18+') : age,
                hospital: p.hospital || '',
                region: p.region || 'Unknown',
                status: pretty(p.caseStatus || ''),
                consent: p.consentStatus === 'on_file' ? 'On file' : pretty(p.consentStatus || 'not obtained'),
                needs: (p.needs || []).map(pretty).join('; '),
                interactions: mine.length,
                supportTypes: support.join('; '),
                lastContact: p.lastInteraction ? toDateInput(p.lastInteraction.date) : '',
                followUp: toDateInput(p.nextFollowUpDate),
                linked: (p.relationships || []).map(r => byId.get(r.patientId)?.fullName).filter(Boolean).join('; '),
                email: p.contactInfo?.email || '',
                phone: p.contactInfo?.phone || '',
            };
            return { id: p.id as string, values: Object.fromEntries(columns.map(c => [c, all[c]])) };
        });

    return {
        rangeLabel: describeRange(filters.from, filters.to),
        totals: {
            people: shown.length,
            contacted: byPerson.size,
            interactions: periodInteractions.length,
            newPeople: shown.filter(p => inRange(p.createdAt, filters.from, filters.to)).length,
            followUpsDue: shown.filter(p => { const f = toDateInput(p.nextFollowUpDate); return Boolean(f) && f <= today && p.caseStatus === 'active'; }).length,
            consentMissing: shown.filter(p => isServiceRecipient(p) && p.consentStatus !== 'on_file').length,
        },
        byHospital: tally(shown.map(p => p.hospital || 'Not recorded')),
        byRegion: tally(shown.map(p => p.region || 'Unknown')),
        bySupportType: tally(periodInteractions.flatMap(i => i.supportTypes || [])),
        byInteractionType: tally(periodInteractions.map(i => pretty(i.type || 'other'))),
        byMonth: tally(periodInteractions.map(i => toDateInput(i.date).slice(0, 7))).sort((a, b) => a.label.localeCompare(b.label)),
        columns,
        rows,
    };
}

export function reportColumnLabel(key: ReportColumn): string {
    return REPORT_COLUMNS.find(c => c.key === key)?.label || key;
}
