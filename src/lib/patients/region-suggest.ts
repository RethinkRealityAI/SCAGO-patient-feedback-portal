/**
 * Work out a patient's SCAGO region from what we already know about them:
 * the city on their consent form, their postal code, their hospital, or their
 * address. Pure functions, so the same rules drive the intake screen, CSV
 * import, the admin review queue and the tests.
 *
 * Every rule ends in a city slug that is looked up in the city -> region map
 * the admins manage (Settings > Regions), so there is one source of truth for
 * which city belongs to which region.
 *
 * Confidence:
 * - "certain": the city is in the map (exactly, by a known alias, or named in
 *   free text like "Waterloo, ON"), or two independent clues agree. Assigned
 *   automatically.
 * - "likely": a single indirect clue (postal code, hospital, a close spelling).
 *   Shown to an admin as a one-click suggestion; never applied silently.
 * - "none": nothing to go on.
 */
import { normalizeCityValue } from '@/lib/city-to-region';
import type { RegionSource } from '@/types/patient';

export type RegionConfidence = 'certain' | 'likely' | 'none';

export interface RegionSuggestion {
    region: string;
    confidence: RegionConfidence;
    source: RegionSource | null;
    /** Plain-language reason, e.g. "City on consent form: Brampton". */
    reason: string;
    /** Other regions individual clues pointed to, when they disagree. */
    conflicts?: string[];
}

export interface RegionInput {
    city?: unknown;
    postalCode?: string | null;
    hospital?: string | null;
    address?: string | null;
}

export interface RegionContext {
    /** City slug -> region (the effective map from Settings > Regions). */
    cityToRegion: Record<string, string>;
    /** Configured region names; suggestions outside this list are dropped. */
    validRegions?: string[];
    /** Extra city labels (e.g. the form's City list) so close spellings can be matched. */
    cityLabels?: Array<{ value: string; label: string }>;
}

export const UNKNOWN = 'Unknown';

/** "Richmond Hill, ON" -> "richmond-hill-on". */
export function slugify(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[’']/g, '')
        .replace(/\bst\.?\s/g, 'st ')
        .replace(/\bsaint\b/g, 'st')
        .replace(/\bsainte\b/g, 'ste')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

/**
 * Places people write that are not in the city list but belong to a listed
 * city (former municipalities and well-known neighbourhoods).
 */
export const CITY_ALIASES: Record<string, string> = {
    scarborough: 'toronto',
    etobicoke: 'toronto',
    'north-york': 'toronto',
    'east-york': 'toronto',
    york: 'toronto',
    'downtown-toronto': 'toronto',
    'toronto-on': 'toronto',
    gta: 'toronto',
    thornhill: 'vaughan',
    woodbridge: 'vaughan',
    maple: 'vaughan',
    concord: 'vaughan',
    unionville: 'markham',
    stouffville: 'markham',
    'whitchurch-stouffville': 'markham',
    bolton: 'brampton',
    caledon: 'brampton',
    'port-credit': 'mississauga',
    streetsville: 'mississauga',
    courtice: 'oshawa',
    bowmanville: 'oshawa',
    clarington: 'oshawa',
    whitby: 'oshawa',
    'stoney-creek': 'hamilton',
    ancaster: 'hamilton',
    dundas: 'hamilton',
    waterdown: 'hamilton',
    binbrook: 'hamilton',
    kanata: 'ottawa',
    nepean: 'ottawa',
    orleans: 'ottawa',
    gloucester: 'ottawa',
    barrhaven: 'ottawa',
    vanier: 'ottawa',
    'kitchener-waterloo': 'kitchener',
    'k-w': 'kitchener',
    'sudbury-on': 'sudbury',
    'sault-saint-marie': 'sault-ste-marie',
    'the-soo': 'sault-ste-marie',
};

/**
 * Hospitals that treat sickle cell disease whose names do not say the city.
 * Keyword (slug fragment) -> city slug.
 */
export const HOSPITAL_CITY_HINTS: Array<[string, string]> = [
    ['sick-children', 'toronto'],
    ['sickkids', 'toronto'],
    ['sunnybrook', 'toronto'],
    ['st-michaels', 'toronto'],
    ['toronto-general', 'toronto'],
    ['toronto-western', 'toronto'],
    ['mount-sinai', 'toronto'],
    ['sinai-health', 'toronto'],
    ['princess-margaret', 'toronto'],
    ['north-york-general', 'toronto'],
    ['humber-river', 'toronto'],
    ['michael-garron', 'toronto'],
    ['toronto-east-general', 'toronto'],
    ['scarborough', 'toronto'],
    ['unity-health', 'toronto'],
    ['university-health-network', 'toronto'],
    ['uhn', 'toronto'],
    ['trillium', 'mississauga'],
    ['credit-valley', 'mississauga'],
    ['william-osler', 'brampton'],
    ['etobicoke-general', 'toronto'],
    ['mackenzie', 'richmond-hill'],
    ['cortellucci', 'vaughan'],
    ['lakeridge', 'oshawa'],
    ['halton-healthcare', 'oakville'],
    ['joseph-brant', 'burlington'],
    ['royal-victoria-regional', 'barrie'],
    ['mcmaster', 'hamilton'],
    ['juravinski', 'hamilton'],
    ['hamilton-health-sciences', 'hamilton'],
    ['cheo', 'ottawa'],
    ['childrens-hospital-of-eastern-ontario', 'ottawa'],
    ['the-ottawa-hospital', 'ottawa'],
    ['montfort', 'ottawa'],
    ['queensway-carleton', 'ottawa'],
    ['kingston-health-sciences', 'kingston'],
    ['kingston-general', 'kingston'],
    ['hotel-dieu-hospital-kingston', 'kingston'],
    ['london-health-sciences', 'london'],
    ['victoria-hospital', 'london'],
    ['university-hospital', 'london'],
    ['grand-river', 'kitchener'],
    ['st-marys-general', 'kitchener'],
    ['windsor-regional', 'windsor'],
    ['health-sciences-north', 'sudbury'],
    ['thunder-bay-regional', 'thunder-bay'],
    ['niagara-health', 'st-catharines'],
];

/**
 * Forward sortation area (first 3 postal characters) -> a representative city
 * slug. Ordered: the first matching prefix wins. Rural "0" areas (e.g. K0A)
 * span several regions, so they are left out on purpose, except where the
 * whole area sits in one region.
 */
const FSA_RULES: Array<[RegExp, string]> = [
    [/^M/, 'toronto'],
    [/^L0R/, 'hamilton'],
    [/^L0/, ''],
    [/^L1/, 'oshawa'],
    [/^L2/, 'st-catharines'],
    [/^L3[BCK]/, 'st-catharines'],
    [/^L3V/, 'orillia'],
    [/^L3/, 'markham'],
    [/^L4[MN]/, 'barrie'],
    [/^L4/, 'vaughan'],
    [/^L5/, 'mississauga'],
    [/^L6[HJKLM]/, 'oakville'],
    [/^L6/, 'brampton'],
    [/^L7[LMNPRST]/, 'burlington'],
    [/^L7/, 'brampton'],
    [/^L8/, 'hamilton'],
    [/^L9[ABCGHK]/, 'hamilton'],
    [/^L9T/, 'milton'],
    [/^K0/, ''],
    [/^K[124]/, 'ottawa'],
    [/^K6/, 'ottawa'],
    [/^K7/, 'kingston'],
    [/^K8[NPRV]/, 'belleville'],
    [/^K8/, 'ottawa'],
    [/^K9/, 'peterborough'],
    [/^N0/, ''],
    [/^N1/, 'guelph'],
    [/^N2/, 'kitchener'],
    [/^N3[CEH]/, 'cambridge'],
    [/^N3[PRSTV]/, 'brantford'],
    [/^N[4567]/, 'london'],
    [/^N[89]/, 'windsor'],
    [/^P0/, ''],
    [/^P3/, 'sudbury'],
    [/^P7/, 'thunder-bay'],
    [/^P6/, 'sault-ste-marie'],
    [/^P1[AB]/, 'north-bay'],
];

/** Fallback city per first letter when the specific city isn't in the map. */
const FSA_LETTER_FALLBACK: Record<string, string[]> = {
    M: ['toronto'],
    P: ['sudbury', 'greater-sudbury', 'thunder-bay', 'north-bay'],
};

/** "m5g 1x8" -> "M5G"; null when it isn't an Ontario-looking postal code. */
export function postalPrefix(postalCode: string | null | undefined): string | null {
    if (!postalCode) return null;
    const cleaned = postalCode.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const fsa = cleaned.slice(0, 3);
    return /^[KLMNP]\d[A-Z]$/.test(fsa) ? fsa : null;
}

/** Edit distance, capped (stops early once it exceeds `max`). */
export function levenshtein(a: string, b: string, max = 3): number {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        let rowMin = i;
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
            rowMin = Math.min(rowMin, cur[j]);
        }
        if (rowMin > max) return max + 1;
        prev = cur;
    }
    return prev[b.length];
}

/** The earliest known city named as whole words in a slug ("waterloo-on" -> "waterloo"). */
export function knownCityIn(slug: string, known: Iterable<string>): string {
    if (!slug) return '';
    const words = `-${slug}-`;
    let best = '';
    let bestAt = Infinity;
    for (const city of known) {
        if (!city || city === 'other') continue;
        const at = words.indexOf(`-${city}-`);
        if (at !== -1 && (at < bestAt || (at === bestAt && city.length > best.length))) {
            best = city;
            bestAt = at;
        }
    }
    return best;
}

function labelFor(slug: string, ctx: RegionContext): string {
    const fromList = ctx.cityLabels?.find(c => c.value === slug)?.label;
    if (fromList) return fromList;
    return slug.split('-').map(w => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}

interface Clue {
    region: string;
    source: RegionSource;
    strong: boolean;
    reason: string;
}

function regionOf(slug: string, ctx: RegionContext): string {
    if (!slug) return '';
    const region = ctx.cityToRegion[slug] || ctx.cityToRegion[CITY_ALIASES[slug] || ''] || '';
    if (!region || region === UNKNOWN) return '';
    if (ctx.validRegions && !ctx.validRegions.includes(region)) return '';
    return region;
}

/** A city answer (slug, label or {selection, other}) as a map city, with how it matched. */
function cityClue(city: unknown, ctx: RegionContext): Clue | null {
    const raw = normalizeCityValue(city);
    if (!raw || raw === 'other') return null;
    const slug = slugify(raw);
    const display = typeof city === 'string' ? city : raw;

    const exact = regionOf(slug, ctx);
    if (exact) return { region: exact, source: 'intake_city', strong: true, reason: `City: ${labelFor(CITY_ALIASES[slug] || slug, ctx)}` };

    const known = [...Object.keys(ctx.cityToRegion), ...Object.keys(CITY_ALIASES)];
    const named = knownCityIn(slug, known);
    const namedRegion = regionOf(named, ctx);
    if (namedRegion) {
        return { region: namedRegion, source: 'intake_city', strong: true, reason: `City: "${display}" names ${labelFor(CITY_ALIASES[named] || named, ctx)}` };
    }

    // Close spelling ("Missisauga", "Scarbourgh"): a suggestion, never automatic.
    const candidates = new Set([...known, ...(ctx.cityLabels || []).map(c => c.value)]);
    let best = '';
    let bestDist = Infinity;
    for (const cand of candidates) {
        if (!cand || cand === 'other') continue;
        const allowed = cand.length >= 9 ? 2 : cand.length >= 5 ? 1 : 0;
        if (allowed === 0) continue;
        const d = levenshtein(slug, cand, allowed);
        if (d <= allowed && d < bestDist) {
            best = cand;
            bestDist = d;
        }
    }
    const fuzzyRegion = regionOf(best, ctx);
    if (fuzzyRegion) {
        return { region: fuzzyRegion, source: 'intake_city', strong: false, reason: `City "${display}" looks like ${labelFor(CITY_ALIASES[best] || best, ctx)}` };
    }
    return null;
}

function postalClue(postalCode: string | null | undefined, ctx: RegionContext): Clue | null {
    const fsa = postalPrefix(postalCode);
    if (!fsa) return null;
    const rule = FSA_RULES.find(([re]) => re.test(fsa));
    if (rule && rule[1] === '') return null; // rural area spanning several regions
    const candidates = [rule?.[1] || '', ...(FSA_LETTER_FALLBACK[fsa[0]] || [])].filter(Boolean);
    for (const slug of candidates) {
        const region = regionOf(slug, ctx);
        if (region) return { region, source: 'postal_code', strong: false, reason: `Postal code ${fsa} is in the ${labelFor(slug, ctx)} area` };
    }
    return null;
}

function hospitalClue(hospital: string | null | undefined, ctx: RegionContext): Clue | null {
    if (!hospital || !hospital.trim()) return null;
    const slug = slugify(hospital);
    const named = knownCityIn(slug, Object.keys(ctx.cityToRegion));
    let city = named;
    if (!regionOf(city, ctx)) {
        city = HOSPITAL_CITY_HINTS.find(([kw]) => `-${slug}-`.includes(`-${kw}-`))?.[1] || '';
    }
    const region = regionOf(city, ctx);
    if (!region) return null;
    return { region, source: 'hospital', strong: false, reason: `Hospital: ${hospital.trim()} (${labelFor(city, ctx)})` };
}

function addressClue(address: string | null | undefined, ctx: RegionContext): Clue | null {
    if (!address || !address.trim()) return null;
    const slug = slugify(address);
    const named = knownCityIn(slug, [...Object.keys(ctx.cityToRegion), ...Object.keys(CITY_ALIASES)]);
    const region = regionOf(named, ctx);
    if (!region) return null;
    return { region, source: 'intake_city', strong: false, reason: `Address mentions ${labelFor(CITY_ALIASES[named] || named, ctx)}` };
}

/**
 * Best region for a person, with how sure we are and why.
 * Postal codes, hospitals and addresses are clues about where someone lives or
 * gets care, so a single one is only a suggestion; two that agree are enough.
 */
export function suggestRegion(input: RegionInput, ctx: RegionContext): RegionSuggestion {
    const city = cityClue(input.city, ctx);
    if (city?.strong) return { region: city.region, confidence: 'certain', source: city.source, reason: city.reason };

    const clues = [city, postalClue(input.postalCode, ctx), addressClue(input.address, ctx), hospitalClue(input.hospital, ctx)]
        .filter((c): c is Clue => c !== null);
    if (clues.length === 0) return { region: UNKNOWN, confidence: 'none', source: null, reason: 'No city, postal code or hospital to go on' };

    const votes = new Map<string, Clue[]>();
    for (const clue of clues) votes.set(clue.region, [...(votes.get(clue.region) || []), clue]);
    const ranked = [...votes.entries()].sort((a, b) => b[1].length - a[1].length);
    const [topRegion, topClues] = ranked[0];
    const conflicts = ranked.slice(1).map(([r]) => r);
    const agreeing = new Set(topClues.map(c => c.source)).size;
    const reason = topClues.map(c => c.reason).join('; ');
    const confidence: RegionConfidence = agreeing >= 2 && conflicts.length === 0 ? 'certain' : 'likely';
    return {
        region: topRegion,
        confidence,
        source: topClues[0].source,
        reason,
        ...(conflicts.length ? { conflicts } : {}),
    };
}
