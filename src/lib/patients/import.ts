/**
 * Spreadsheet import: column guessing, row clean-up and validation. Pure
 * functions shared by the import screen (preview) and the server (commit).
 */
import { normalizeName, phoneDigits } from './name-utils';

export const IMPORT_FIELDS = [
    { key: 'fullName', label: 'Full name' },
    { key: 'firstName', label: 'First name' },
    { key: 'lastName', label: 'Last name' },
    { key: 'dateOfBirth', label: 'Date of birth' },
    { key: 'email', label: 'Email' },
    { key: 'phone', label: 'Phone' },
    { key: 'address', label: 'Street address' },
    { key: 'city', label: 'City' },
    { key: 'postalCode', label: 'Postal code' },
    { key: 'hospital', label: 'Hospital' },
    { key: 'mrn', label: 'MRN' },
    { key: 'diagnosis', label: 'Diagnosis' },
    { key: 'consent', label: 'Consent on file (yes/no)' },
    { key: 'notes', label: 'Notes' },
    { key: 'guardianName', label: 'Parent / guardian name' },
    { key: 'guardianRelationship', label: 'Parent / guardian relationship' },
    { key: 'guardianPhone', label: 'Parent / guardian phone' },
    { key: 'guardianEmail', label: 'Parent / guardian email' },
] as const;

export type ImportField = typeof IMPORT_FIELDS[number]['key'];
export type ColumnMapping = Partial<Record<ImportField, string>>;
export type DateOrder = 'ymd' | 'mdy' | 'dmy';

const ALIASES: Record<ImportField, string[]> = {
    fullName: ['full name', 'name', 'patient name', 'patient', 'client name', 'client'],
    firstName: ['first name', 'first', 'given name', 'firstname', 'fname'],
    lastName: ['last name', 'last', 'surname', 'family name', 'lastname', 'lname'],
    dateOfBirth: ['date of birth', 'dob', 'birth date', 'birthdate', 'birthday', 'd.o.b.'],
    email: ['email', 'e-mail', 'email address'],
    phone: ['phone', 'phone number', 'telephone', 'cell', 'mobile', 'contact number'],
    address: ['address', 'street address', 'street', 'address line 1'],
    city: ['city', 'town', 'municipality'],
    postalCode: ['postal code', 'postal', 'postcode', 'zip', 'postal/zip'],
    hospital: ['hospital', 'primary hospital', 'treating hospital', 'clinic', 'site'],
    mrn: ['mrn', 'medical record number', 'chart number', 'hospital id'],
    diagnosis: ['diagnosis', 'condition', 'genotype'],
    consent: ['consent', 'consent on file', 'consent status', 'consented'],
    notes: ['notes', 'comments', 'note'],
    guardianName: ['guardian', 'guardian name', 'parent', 'parent name', 'caregiver', 'caregiver name', 'parent/guardian'],
    guardianRelationship: ['guardian relationship', 'relationship', 'relation', 'parent relationship'],
    guardianPhone: ['guardian phone', 'parent phone', 'caregiver phone'],
    guardianEmail: ['guardian email', 'parent email', 'caregiver email'],
};

function clean(h: string): string {
    return h.toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Best guess at which column holds each field. Each column is used once. */
export function guessMapping(headers: string[]): ColumnMapping {
    const mapping: ColumnMapping = {};
    const used = new Set<string>();
    // Exact alias matches first, then "contains" matches.
    for (const pass of ['exact', 'contains'] as const) {
        for (const field of Object.keys(ALIASES) as ImportField[]) {
            if (mapping[field]) continue;
            const hit = headers.find(h => {
                if (used.has(h)) return false;
                const c = clean(h);
                return ALIASES[field].map(clean).some(a => (pass === 'exact' ? c === a : c.includes(a) && a.length > 3));
            });
            if (hit) { mapping[field] = hit; used.add(hit); }
        }
    }
    // "Name" alone is ambiguous when first/last columns exist.
    if (mapping.fullName && mapping.firstName && mapping.lastName) delete mapping.fullName;
    return mapping;
}

/** Which order the file's slash dates use, from the values themselves. */
export function detectDateOrder(values: string[]): { order: DateOrder; ambiguous: boolean } {
    let mdy = 0;
    let dmy = 0;
    let iso = 0;
    for (const v of values) {
        const t = (v || '').trim();
        if (/^\d{4}-\d{1,2}-\d{1,2}/.test(t)) { iso += 1; continue; }
        const m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
        if (!m) continue;
        const a = Number(m[1]);
        const b = Number(m[2]);
        if (a > 12 && b <= 12) dmy += 1;
        else if (b > 12 && a <= 12) mdy += 1;
    }
    if (iso >= mdy + dmy && iso > 0) return { order: 'ymd', ambiguous: false };
    if (dmy > mdy) return { order: 'dmy', ambiguous: mdy > 0 };
    if (mdy > dmy) return { order: 'mdy', ambiguous: dmy > 0 };
    return { order: 'mdy', ambiguous: values.some(v => /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test((v || '').trim())) };
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function valid(y: number, m: number, d: number): string | null {
    if (y < 1900 || y > new Date().getFullYear() || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCMonth() !== m - 1) return null;
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** "YYYY-MM-DD", or null if it cannot be read. Excel serial numbers are supported. */
export function parseImportDate(raw: unknown, order: DateOrder): string | null {
    if (raw === null || raw === undefined || raw === '') return null;
    if (typeof raw === 'number' && raw > 0 && raw < 80000) {
        const d = new Date(Date.UTC(1899, 11, 30) + raw * 86400000);
        return valid(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
    if (raw instanceof Date) return valid(raw.getFullYear(), raw.getMonth() + 1, raw.getDate());
    const t = String(raw).trim();
    let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
    m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
    if (m) {
        let y = Number(m[3]);
        if (y < 100) y += y > (new Date().getFullYear() % 100) ? 1900 : 2000;
        const [a, b] = [Number(m[1]), Number(m[2])];
        return order === 'dmy' ? valid(y, b, a) : valid(y, a, b);
    }
    m = t.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/);
    if (m) {
        const mon = MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()];
        if (mon) return valid(Number(m[3]), mon, Number(m[2]));
    }
    m = t.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/);
    if (m) {
        const mon = MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()];
        if (mon) return valid(Number(m[3]), mon, Number(m[1]));
    }
    return null;
}

export interface ImportRow {
    /** 1-based row number in the file (after the header). */
    rowNumber: number;
    fullName: string;
    dateOfBirth?: string;
    email?: string;
    phone?: string;
    address?: string;
    city?: string;
    postalCode?: string;
    hospital?: string;
    mrn?: string;
    diagnosis?: string;
    consentOnFile?: boolean;
    notes?: string;
    guardian?: { fullName: string; relationship: string; phone?: string; email?: string };
    errors: string[];
    warnings: string[];
}

const RELATIONSHIP_WORDS: Record<string, string> = {
    mother: 'parent', father: 'parent', mom: 'parent', dad: 'parent', parent: 'parent',
    guardian: 'guardian', grandmother: 'grandparent', grandfather: 'grandparent', grandparent: 'grandparent',
    caregiver: 'caregiver', aunt: 'other_family', uncle: 'other_family', sister: 'sibling', brother: 'sibling',
};

/** Map a free-text relationship ("Mother", "Legal guardian") to a relationship type. */
export function relationshipFromText(text: string | undefined): string {
    const t = (text || '').toLowerCase();
    for (const [word, type] of Object.entries(RELATIONSHIP_WORDS)) if (t.includes(word)) return type;
    return 'parent';
}

function cell(row: Record<string, unknown>, mapping: ColumnMapping, field: ImportField): string {
    const col = mapping[field];
    if (!col) return '';
    const v = row[col];
    return v === null || v === undefined ? '' : String(v).trim();
}

/** Turn one spreadsheet row into a clean import row with any problems listed. */
export function buildImportRow(row: Record<string, unknown>, rowNumber: number, mapping: ColumnMapping, order: DateOrder): ImportRow {
    const errors: string[] = [];
    const warnings: string[] = [];
    const first = cell(row, mapping, 'firstName');
    const last = cell(row, mapping, 'lastName');
    const rawName = cell(row, mapping, 'fullName') || [first, last].filter(Boolean).join(' ');
    const fullName = normalizeName(rawName);
    if (!fullName) errors.push('No name');
    else if (fullName.split(' ').length === 1) warnings.push('Only one name given');

    const dobRaw = mapping.dateOfBirth ? row[mapping.dateOfBirth] : '';
    const dateOfBirth = parseImportDate(dobRaw as unknown, order) || undefined;
    if (dobRaw !== '' && dobRaw !== undefined && dobRaw !== null && !dateOfBirth) warnings.push(`Could not read date of birth "${String(dobRaw)}"`);

    let email = cell(row, mapping, 'email').toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { warnings.push(`Email "${email}" looks wrong, left out`); email = ''; }
    const phone = cell(row, mapping, 'phone');
    if (phone && phoneDigits(phone).length < 7) warnings.push('Phone number looks short');

    const consentText = cell(row, mapping, 'consent').toLowerCase();
    const consentOnFile = consentText ? /^(y|yes|true|1|on file|signed|obtained|x)/.test(consentText) : undefined;

    const gName = normalizeName(cell(row, mapping, 'guardianName'));
    const guardian = gName ? {
        fullName: gName,
        relationship: relationshipFromText(cell(row, mapping, 'guardianRelationship')),
        phone: cell(row, mapping, 'guardianPhone') || undefined,
        email: cell(row, mapping, 'guardianEmail').toLowerCase() || undefined,
    } : undefined;

    return {
        rowNumber,
        fullName,
        dateOfBirth,
        email: email || undefined,
        phone: phone || undefined,
        address: cell(row, mapping, 'address') || undefined,
        city: cell(row, mapping, 'city') || undefined,
        postalCode: cell(row, mapping, 'postalCode').toUpperCase() || undefined,
        hospital: cell(row, mapping, 'hospital') || undefined,
        mrn: cell(row, mapping, 'mrn') || undefined,
        diagnosis: cell(row, mapping, 'diagnosis') || undefined,
        consentOnFile,
        notes: cell(row, mapping, 'notes') || undefined,
        guardian,
        errors,
        warnings,
    };
}
