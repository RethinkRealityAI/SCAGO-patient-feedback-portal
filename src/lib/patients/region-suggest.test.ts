import { describe, expect, it } from 'vitest';
import { DEFAULT_CITY_TO_REGION } from '@/lib/city-to-region';
import { levenshtein, postalPrefix, slugify, suggestRegion } from './region-suggest';

const ctx = {
    cityToRegion: DEFAULT_CITY_TO_REGION as Record<string, string>,
    validRegions: ['GTA', 'Hamilton-Wentworth', 'East', 'West', 'North', 'Unknown'],
};

describe('slugify / postalPrefix / levenshtein', () => {
    it('normalizes place names', () => {
        expect(slugify('St. Catharines')).toBe('st-catharines');
        expect(slugify('Saint Catharines')).toBe('st-catharines');
        expect(slugify('Sault Ste. Marie')).toBe('sault-ste-marie');
        expect(slugify('  Orléans ')).toBe('orleans');
    });
    it('reads Ontario postal prefixes only', () => {
        expect(postalPrefix('m5g 1x8')).toBe('M5G');
        expect(postalPrefix('L8N3Z5')).toBe('L8N');
        expect(postalPrefix('V6B 1A1')).toBeNull();
        expect(postalPrefix('')).toBeNull();
    });
    it('measures edit distance with a cap', () => {
        expect(levenshtein('missisauga', 'mississauga')).toBe(1);
        expect(levenshtein('toronto', 'ottawa', 2)).toBeGreaterThan(2);
    });
});

describe('suggestRegion', () => {
    it('is certain for a mapped city (slug, label, {selection} or alias)', () => {
        expect(suggestRegion({ city: 'brampton' }, ctx)).toMatchObject({ region: 'GTA', confidence: 'certain', source: 'intake_city' });
        expect(suggestRegion({ city: 'Thunder Bay' }, ctx)).toMatchObject({ region: 'North', confidence: 'certain' });
        expect(suggestRegion({ city: { selection: 'hamilton' } }, ctx)).toMatchObject({ region: 'Hamilton-Wentworth', confidence: 'certain' });
        expect(suggestRegion({ city: { selection: 'other', other: 'Scarborough' } }, ctx)).toMatchObject({ region: 'GTA', confidence: 'certain' });
        expect(suggestRegion({ city: 'Kanata' }, ctx)).toMatchObject({ region: 'East', confidence: 'certain' });
    });

    it('is certain when free text names a mapped city', () => {
        expect(suggestRegion({ city: { selection: 'other', other: 'Waterloo, ON' } }, ctx)).toMatchObject({ region: 'West', confidence: 'certain' });
    });

    it('only suggests a close spelling', () => {
        const s = suggestRegion({ city: { selection: 'other', other: 'Missisauga' } }, ctx);
        expect(s).toMatchObject({ region: 'GTA', confidence: 'likely' });
        expect(s.reason).toContain('looks like');
    });

    it('suggests from postal code alone, and is certain when two clues agree', () => {
        expect(suggestRegion({ postalCode: 'L8N 3Z5' }, ctx)).toMatchObject({ region: 'Hamilton-Wentworth', confidence: 'likely', source: 'postal_code' });
        expect(suggestRegion({ postalCode: 'M5G 1X8', hospital: 'The Hospital for Sick Children' }, ctx))
            .toMatchObject({ region: 'GTA', confidence: 'certain' });
    });

    it('uses hospitals that name or imply a city', () => {
        expect(suggestRegion({ hospital: 'Brampton Civic Hospital' }, ctx)).toMatchObject({ region: 'GTA', confidence: 'likely', source: 'hospital' });
        expect(suggestRegion({ hospital: 'CHEO' }, ctx)).toMatchObject({ region: 'East', confidence: 'likely' });
        expect(suggestRegion({ hospital: 'Health Sciences North' }, ctx)).toMatchObject({ region: 'North' });
    });

    it('stays a suggestion and reports conflicts when clues disagree', () => {
        const s = suggestRegion({ postalCode: 'K1H 8L1', hospital: 'Hospital for Sick Children' }, ctx);
        expect(s.confidence).toBe('likely');
        expect(s.conflicts?.length).toBe(1);
    });

    it('leaves rural postal areas and empty input unknown', () => {
        expect(suggestRegion({ postalCode: 'K0A 1A0' }, ctx)).toMatchObject({ region: 'Unknown', confidence: 'none' });
        expect(suggestRegion({}, ctx)).toMatchObject({ region: 'Unknown', confidence: 'none' });
        expect(suggestRegion({ city: { selection: 'other', other: 'Somewhere' } }, ctx).confidence).toBe('none');
    });

    it('follows the admin-managed map rather than built-in guesses', () => {
        const custom = { ...ctx, cityToRegion: { ...ctx.cityToRegion, 'st-catharines': 'Hamilton-Wentworth' } };
        expect(suggestRegion({ city: 'st-catharines' }, custom).region).toBe('Hamilton-Wentworth');
        expect(suggestRegion({ postalCode: 'L2R 1A1' }, custom).region).toBe('Hamilton-Wentworth');
    });

    it('drops regions that are not configured', () => {
        const limited = { ...ctx, validRegions: ['GTA', 'Unknown'] };
        expect(suggestRegion({ city: 'ottawa' }, limited).confidence).toBe('none');
    });
});
