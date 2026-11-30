/**
 * Name clean-up and duplicate matching for patient records (pure functions).
 * Used by CSV import, consent intake (to spot the respondent among the
 * "Individual" names) and the duplicate checks.
 */

const PARTICLES = new Set(['de', 'da', 'del', 'della', 'der', 'di', 'du', 'la', 'le', 'van', 'von', 'bin', 'ibn', 'al']);

function capitalizePart(part: string): string {
    if (!part) return part;
    const lower = part.toLowerCase();
    // Mc/Mac surnames: McDonald, MacKenzie (only for longer Mac names, to leave "Mack" alone).
    if (/^mc[a-z]/.test(lower)) return 'Mc' + lower[2].toUpperCase() + lower.slice(3);
    if (/^mac[a-z]{3,}/.test(lower) && !['mack', 'macy', 'machado'].includes(lower)) {
        return 'Mac' + lower[3].toUpperCase() + lower.slice(4);
    }
    return lower[0].toUpperCase() + lower.slice(1);
}

/**
 * Tidy a name as typed or exported from another system:
 * - trims and collapses spaces, drops stray punctuation at the ends
 * - "Doe, Jane" -> "Jane Doe"
 * - ALL CAPS / all lower -> Title Case (O'Brien, Smith-Jones, McDonald);
 *   words that already mix case are left as the person wrote them.
 */
export function normalizeName(raw: string | null | undefined): string {
    if (!raw) return '';
    let name = raw.replace(/\s+/g, ' ').trim().replace(/^[^\p{L}]+|[^\p{L}.)]+$/gu, '');
    const comma = name.match(/^([^,]+),\s*([^,]+)$/);
    if (comma) name = `${comma[2].trim()} ${comma[1].trim()}`;
    return name
        .split(' ')
        .map((word, i) => {
            // A word that already mixes case (DeShawn, MacArthur) is kept as written.
            const letters = word.replace(/[^\p{L}]/gu, '');
            if (letters !== letters.toUpperCase() && letters !== letters.toLowerCase()) return word;
            if (i > 0 && PARTICLES.has(word.toLowerCase())) return word.toLowerCase();
            return word
                .split(/([-'’])/)
                .map(seg => (/^[-'’]$/.test(seg) ? seg : capitalizePart(seg)))
                .join('');
        })
        .join(' ');
}

/** Split "Jane Q. Doe" into first and last (last = final word). */
export function splitName(fullName: string): { first: string; last: string } {
    const parts = normalizeName(fullName).split(' ').filter(Boolean);
    if (parts.length <= 1) return { first: parts[0] || '', last: '' };
    return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] };
}

/** Comparable form: lowercase, no accents or punctuation, initials dropped. */
export function nameTokens(name: string | null | undefined): string[] {
    if (!name) return [];
    return normalizeName(name)
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z\s-]/g, ' ')
        .split(/[\s-]+/)
        .filter(t => t.length > 1);
}

const NICKNAMES: Record<string, string> = {
    bob: 'robert', rob: 'robert', bobby: 'robert',
    bill: 'william', will: 'william', billy: 'william', liam: 'william',
    jim: 'james', jimmy: 'james', jamie: 'james',
    mike: 'michael', mikey: 'michael',
    dave: 'david', joe: 'joseph', joey: 'joseph',
    tom: 'thomas', tommy: 'thomas', chris: 'christopher',
    dan: 'daniel', danny: 'daniel', matt: 'matthew', nick: 'nicholas',
    tony: 'anthony', alex: 'alexander', sam: 'samuel', ben: 'benjamin',
    kate: 'katherine', katie: 'katherine', kathy: 'katherine', cathy: 'catherine',
    liz: 'elizabeth', beth: 'elizabeth', lizzy: 'elizabeth', betty: 'elizabeth',
    jen: 'jennifer', jenny: 'jennifer', sue: 'susan', debbie: 'deborah',
    becky: 'rebecca', abby: 'abigail', maggie: 'margaret', peggy: 'margaret',
    tolu: 'tolulope', tobi: 'oluwatobi', dayo: 'adedayo', dapo: 'oladapo', femi: 'olufemi', funmi: 'olufunmilayo', bimbo: 'abimbola',
};

function canonicalToken(t: string): string {
    return NICKNAMES[t] || t;
}

function editDistance(a: string, b: string): number {
    const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        let diag = prev[0];
        prev[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const tmp = prev[j];
            prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
            diag = tmp;
        }
    }
    return prev[b.length];
}

function tokenSimilarity(a: string, b: string): number {
    if (a === b) return 1;
    if (canonicalToken(a) === canonicalToken(b)) return 0.95;
    const longest = Math.max(a.length, b.length);
    return longest === 0 ? 0 : 1 - editDistance(a, b) / longest;
}

/**
 * 0..1 similarity of two names, tolerant of order ("Doe Jane"), middle
 * names/initials, nicknames (Bob/Robert) and small typos.
 */
export function nameSimilarity(a: string | null | undefined, b: string | null | undefined): number {
    const ta = nameTokens(a);
    const tb = nameTokens(b);
    if (ta.length === 0 || tb.length === 0) return 0;
    const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
    const used = new Set<number>();
    let total = 0;
    for (const t of short) {
        let best = 0;
        let bestIdx = -1;
        long.forEach((u, idx) => {
            if (used.has(idx)) return;
            const s = tokenSimilarity(t, u);
            if (s > best) {
                best = s;
                bestIdx = idx;
            }
        });
        if (bestIdx >= 0) used.add(bestIdx);
        total += best;
    }
    // Matching every word of the shorter name is strong; extra middle names only cost a little.
    const coverage = total / short.length;
    const extraPenalty = Math.min(0.1, (long.length - short.length) * 0.05);
    return Math.max(0, Math.min(1, coverage - extraPenalty));
}

export function phoneDigits(phone: string | null | undefined): string {
    const digits = (phone || '').replace(/\D/g, '');
    return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
}

function sameDay(a: Date | string | null | undefined, b: Date | string | null | undefined): boolean {
    if (!a || !b) return false;
    const da = new Date(a);
    const db = new Date(b);
    if (Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return false;
    return da.toISOString().slice(0, 10) === db.toISOString().slice(0, 10);
}

export interface PersonForMatching {
    id?: string;
    fullName: string;
    dateOfBirth?: Date | string | null;
    email?: string | null;
    phone?: string | null;
    mrn?: string | null;
}

export interface DuplicateMatch {
    id: string;
    fullName: string;
    score: number;
    /** "exact" = almost certainly the same person; "possible" = worth a look. */
    strength: 'exact' | 'possible';
    reasons: string[];
}

/**
 * Existing records that may be the same person. Name alone is never enough
 * for "exact" (common names repeat); it needs a matching date of birth, MRN,
 * email or phone.
 */
export function findDuplicates(person: PersonForMatching, existing: PersonForMatching[], limit = 3): DuplicateMatch[] {
    const matches: DuplicateMatch[] = [];
    const email = (person.email || '').trim().toLowerCase();
    const phone = phoneDigits(person.phone);
    const mrn = (person.mrn || '').trim().toLowerCase();
    for (const other of existing) {
        if (!other.id || (person.id && other.id === person.id)) continue;
        const reasons: string[] = [];
        const nameScore = nameSimilarity(person.fullName, other.fullName);
        const dobMatch = sameDay(person.dateOfBirth, other.dateOfBirth);
        const emailMatch = Boolean(email) && email === (other.email || '').trim().toLowerCase();
        const phoneMatch = phone.length >= 7 && phone === phoneDigits(other.phone);
        const mrnMatch = Boolean(mrn) && mrn === (other.mrn || '').trim().toLowerCase();

        if (nameScore >= 0.98) reasons.push('Same name');
        else if (nameScore >= 0.82) reasons.push('Similar name');
        if (dobMatch) reasons.push('Same date of birth');
        if (mrnMatch) reasons.push('Same MRN');
        if (emailMatch) reasons.push('Same email');
        if (phoneMatch) reasons.push('Same phone');

        const identifiers = [dobMatch, mrnMatch, emailMatch, phoneMatch].filter(Boolean).length;
        let score = nameScore * 0.6 + Math.min(identifiers, 2) * 0.2;
        // Same email/phone but a different name is usually a family member, not a duplicate.
        if (nameScore < 0.82 && !mrnMatch) score = Math.min(score, 0.45);

        const exact = mrnMatch || (nameScore >= 0.82 && identifiers >= 1);
        const possible = exact || nameScore >= 0.9;
        if (!possible) continue;
        matches.push({ id: other.id, fullName: other.fullName, score, strength: exact ? 'exact' : 'possible', reasons });
    }
    return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}
