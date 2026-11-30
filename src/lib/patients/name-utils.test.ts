import { describe, expect, it } from 'vitest';
import { findDuplicates, nameSimilarity, normalizeName, phoneDigits, splitName } from './name-utils';

describe('normalizeName', () => {
    it('tidies case, spacing and "Last, First"', () => {
        expect(normalizeName('  JANE   DOE ')).toBe('Jane Doe');
        expect(normalizeName('doe, jane')).toBe('Jane Doe');
        expect(normalizeName("mary o'brien-smith")).toBe("Mary O'Brien-Smith");
        expect(normalizeName('RONALD MCDONALD')).toBe('Ronald McDonald');
        expect(normalizeName('ludwig van beethoven')).toBe('Ludwig van Beethoven');
    });
    it('keeps names that already mix case', () => {
        expect(normalizeName('DeShawn MacArthur')).toBe('DeShawn MacArthur');
        expect(normalizeName('Oluwaseun Adeyemi')).toBe('Oluwaseun Adeyemi');
    });
    it('splits first and last', () => {
        expect(splitName('Jane Q Doe')).toEqual({ first: 'Jane Q', last: 'Doe' });
        expect(splitName('Cher')).toEqual({ first: 'Cher', last: '' });
    });
});

describe('nameSimilarity', () => {
    it('handles order, middle names, nicknames and typos', () => {
        expect(nameSimilarity('Jane Doe', 'Doe, Jane')).toBe(1);
        expect(nameSimilarity('Jane Doe', 'Jane A. Doe')).toBeGreaterThan(0.9);
        expect(nameSimilarity('Bob Smith', 'Robert Smith')).toBeGreaterThan(0.9);
        expect(nameSimilarity('Chukwuemeka Obi', 'Chukwuemka Obi')).toBeGreaterThan(0.9);
        expect(nameSimilarity('Jane Doe', 'John Smith')).toBeLessThan(0.5);
    });
});

describe('phoneDigits', () => {
    it('drops formatting and the leading 1', () => {
        expect(phoneDigits('+1 (416) 555-0101')).toBe('4165550101');
    });
});

describe('findDuplicates', () => {
    const existing = [
        { id: 'a', fullName: 'Jane Doe', dateOfBirth: '2010-05-01', email: 'mom@example.com' },
        { id: 'b', fullName: 'John Doe', dateOfBirth: '2012-07-09', email: 'mom@example.com' },
        { id: 'c', fullName: 'Jane Doe', dateOfBirth: '1980-01-01' },
    ];

    it('is exact with a matching name and identifier', () => {
        const [top] = findDuplicates({ fullName: 'JANE DOE', dateOfBirth: new Date('2010-05-01') }, existing);
        expect(top).toMatchObject({ id: 'a', strength: 'exact' });
        expect(top.reasons).toContain('Same date of birth');
    });

    it('flags a same-name person with a different birthday only as possible', () => {
        const matches = findDuplicates({ fullName: 'Jane Doe', dateOfBirth: '2010-05-01' }, existing);
        expect(matches.find(m => m.id === 'c')?.strength).toBe('possible');
    });

    it('does not treat a sibling sharing a parent email as a duplicate', () => {
        const matches = findDuplicates({ fullName: 'Mary Doe', email: 'mom@example.com' }, existing);
        expect(matches.filter(m => m.strength === 'exact')).toHaveLength(0);
    });
});

import { csvCell, toCsv } from './csv';

describe('csv', () => {
    it('quotes, escapes and neutralises formulas', () => {
        expect(csvCell('Jane "JJ" Doe')).toBe('"Jane ""JJ"" Doe"');
        expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
        expect(csvCell(new Date('2020-02-03T12:00:00Z'))).toBe('"2020-02-03"');
        expect(csvCell(['a', 'b'])).toBe('"a; b"');
        expect(toCsv(['A'], [[1]])).toBe('﻿"A"\r\n"1"');
    });
});
