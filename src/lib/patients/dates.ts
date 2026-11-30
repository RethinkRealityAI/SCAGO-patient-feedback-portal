/**
 * Date-only fields (date of birth, consent date, follow-up date).
 *
 * Older records were saved as UTC midnight (`new Date('2010-05-01')`), which
 * shows as the previous day in Ontario. Newer ones are saved at local noon.
 * These helpers read both the same way so a birthday never shifts by a day.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(value: unknown): { y: number; m: number; d: number } | null {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        const [y, m, d] = value.split('-').map(Number);
        return { y, m, d };
    }
    const date = value instanceof Date ? value : new Date(value as string);
    if (Number.isNaN(date.getTime())) return null;
    const utcMidnight = date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0;
    return utcMidnight
        ? { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() }
        : { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() };
}

/** "YYYY-MM-DD" for a date input, or '' when missing. */
export function toDateInput(value: unknown): string {
    const p = parts(value);
    return p ? `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}` : '';
}

/** "May 1, 2010", or the fallback when missing. */
export function formatDateOnly(value: unknown, fallback = '—'): string {
    const p = parts(value);
    return p ? `${MONTHS[p.m - 1]} ${p.d}, ${p.y}` : fallback;
}

/** A date input value stored at local noon, so it reads the same day everywhere. */
export function fromDateInput(value: string | undefined | null): Date | undefined {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
    return new Date(`${value}T12:00:00`);
}

/** Whole years between a date of birth and `at`, or null. */
export function ageFrom(value: unknown, at: Date = new Date()): number | null {
    const p = parts(value);
    if (!p) return null;
    let age = at.getFullYear() - p.y;
    if (at.getMonth() + 1 < p.m || (at.getMonth() + 1 === p.m && at.getDate() < p.d)) age -= 1;
    return age;
}

/**
 * The old consent-intake screen filled a missing date of birth with
 * 2000-01-01, which is why many records show January 1. Treat that value on a
 * consent-created record as "not known".
 */
export function isPlaceholderDob(value: unknown, fromConsent: boolean): boolean {
    return fromConsent && toDateInput(value) === '2000-01-01';
}
