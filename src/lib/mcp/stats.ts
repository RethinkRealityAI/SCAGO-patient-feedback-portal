/**
 * Aggregate statistics over patient-level collections (SERVER-ONLY).
 *
 * This is the ONLY MCP module allowed to read the collections in
 * PHI_COLLECTIONS. It reads only the fields it counts (Firestore `select`),
 * never names, notes or answers, and returns counts in which anything from 1
 * to MIN_CELL_SIZE - 1 is shown as "<5", so no individual can be singled out.
 */
import { MIN_CELL_SIZE } from './config';
import { regionForCity } from '@/lib/region-routing';

export type Cell = number | string;

export function suppress(n: number, min = MIN_CELL_SIZE): Cell {
  return n > 0 && n < min ? `<${min}` : n;
}

export function suppressAll(counts: Record<string, number>, min = MIN_CELL_SIZE): Record<string, Cell> {
  const out: Record<string, Cell> = {};
  for (const [k, v] of Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))) out[k] = suppress(v, min);
  return out;
}

export function tally(values: Array<string | undefined | null>, fallback = '(not set)'): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) {
    const key = typeof v === 'string' && v.trim() ? v.trim() : fallback;
    out[key] = (out[key] || 0) + 1;
  }
  return out;
}

export function toDate(v: unknown): Date | null {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof (v as any).toDate === 'function') return (v as any).toDate();
  if (typeof v === 'string' || typeof v === 'number') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function monthKey(d: Date | null): string | null {
  return d ? `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}` : null;
}

/** Counts per month for the last `months` months, oldest first, suppressed. */
export function byMonth(dates: Array<Date | null>, months: number, now = new Date()): Record<string, Cell> {
  const keys: string[] = [];
  for (let i = months - 1; i >= 0; i--) {
    keys.push(monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)))!);
  }
  const counts: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const d of dates) {
    const k = monthKey(d);
    if (k && k in counts) counts[k] += 1;
  }
  const out: Record<string, Cell> = {};
  for (const k of keys) out[k] = suppress(counts[k]);
  return out;
}

type Firestore = FirebaseFirestore.Firestore;

const NOTE = `Counts from 1 to ${MIN_CELL_SIZE - 1} are shown as "<${MIN_CELL_SIZE}". No individual records are returned.`;

/** Find the form's City (Ontario) question, searching inside groups. */
export function findCityFieldId(survey: any): string | undefined {
  const routed = survey?.emailNotifications?.regionRouting?.sourceFieldId;
  if (typeof routed === 'string' && routed) return routed;
  const walk = (fields: any[]): string | undefined => {
    for (const f of fields || []) {
      if (f?.type === 'city-on' && typeof f.id === 'string') return f.id;
      const inner = walk(f?.fields || []);
      if (inner) return inner;
    }
    return undefined;
  };
  for (const s of survey?.sections || []) {
    const id = walk(s?.fields || []);
    if (id) return id;
  }
  return undefined;
}

export async function submissionStats(
  db: Firestore,
  opts: { formId?: string; months: number; cityToRegion: Record<string, string> },
) {
  const surveys = opts.formId
    ? [await db.collection('surveys').doc(opts.formId).get()].filter((s) => s.exists)
    : (await db.collection('surveys').get()).docs;
  const since = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - (opts.months - 1), 1));

  const forms = [];
  for (const s of surveys) {
    const data = s.data() || {};
    const subs = s.ref.collection('submissions');
    const total = (await subs.count().get()).data().count;
    const cityField = findCityFieldId(data);
    const fields = ['submittedAt', ...(cityField ? [cityField] : [])];
    const recent = await subs.where('submittedAt', '>=', since).select(...fields).get();
    const dates = recent.docs.map((d) => toDate(d.get('submittedAt')));
    const regions = cityField
      ? suppressAll(tally(recent.docs.map((d) => regionForCity(d.get(cityField), opts.cityToRegion))))
      : undefined;
    const held = (await s.ref.collection('heldSubmissions').count().get()).data().count;
    forms.push({
      formId: s.id,
      title: data.title || 'Untitled form',
      totalResponses: suppress(total),
      heldAsPossibleSpam: suppress(held),
      [`last${opts.months}MonthsByMonth`]: byMonth(dates, opts.months),
      ...(regions ? { [`last${opts.months}MonthsByRegion`]: regions } : {}),
    });
  }
  return { note: NOTE, forms };
}

export async function patientStats(db: Firestore, opts: { months: number }) {
  const snap = await db
    .collection('patients')
    .select('region', 'caseStatus', 'consentStatus', 'recordType', 'regionNeedsReview', 'createdAt', 'hospital')
    .get();
  const rows = snap.docs.map((d) => d.data());
  const patients = rows.filter((r) => r.recordType !== 'caregiver');
  const caregivers = rows.length - patients.length;

  const since = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - (opts.months - 1), 1));
  const interactions = await db.collection('patient_interactions').where('date', '>=', since).select('date', 'type').get();

  return {
    note: `${NOTE} Caregivers are counted separately and never as patients.`,
    patients: {
      total: suppress(patients.length),
      byRegion: suppressAll(tally(patients.map((p) => p.region))),
      byCaseStatus: suppressAll(tally(patients.map((p) => p.caseStatus))),
      byConsentStatus: suppressAll(tally(patients.map((p) => p.consentStatus))),
      byHospital: suppressAll(tally(patients.map((p) => p.hospital))),
      regionWaitingForReview: suppress(patients.filter((p) => p.regionNeedsReview).length),
      [`newByMonthLast${opts.months}`]: byMonth(patients.map((p) => toDate(p.createdAt)), opts.months),
    },
    caregivers: suppress(caregivers),
    interactions: {
      [`last${opts.months}MonthsByMonth`]: byMonth(interactions.docs.map((d) => toDate(d.get('date'))), opts.months),
      [`last${opts.months}MonthsByType`]: suppressAll(tally(interactions.docs.map((d) => d.get('type')))),
    },
  };
}

export async function yepStats(db: Firestore) {
  const [participants, mentors, workshops, meetings] = await Promise.all([
    db.collection('yep_participants').select('region', 'approved', 'contractSigned').get(),
    db.collection('yep_mentors').count().get(),
    db.collection('yep_workshops').count().get(),
    db.collection('yep_meetings').count().get(),
  ]);
  return {
    note: NOTE,
    participants: {
      total: suppress(participants.size),
      byRegion: suppressAll(tally(participants.docs.map((d) => d.get('region')))),
      approved: suppressAll(tally(participants.docs.map((d) => (d.get('approved') ? 'approved' : 'not approved')))),
      contractSigned: suppressAll(tally(participants.docs.map((d) => (d.get('contractSigned') ? 'signed' : 'not signed')))),
    },
    mentors: suppress(mentors.data().count),
    workshops: workshops.data().count,
    meetings: suppress(meetings.data().count),
  };
}

/** How many responses a form has stored (suppressed). */
export async function responseCount(db: Firestore, formId: string): Promise<number> {
  return (await db.collection('surveys').doc(formId).collection('submissions').count().get()).data().count;
}

/** Patients per region, used to warn before a region is removed (suppressed by callers). */
export async function patientsPerRegion(db: Firestore): Promise<Record<string, number>> {
  const snap = await db.collection('patients').select('region').get();
  return tally(snap.docs.map((d) => d.get('region')));
}
