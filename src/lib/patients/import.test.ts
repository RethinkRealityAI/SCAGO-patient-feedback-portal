import { describe, expect, it } from 'vitest';
import { buildImportRow, detectDateOrder, guessMapping, parseImportDate, relationshipFromText } from './import';

describe('guessMapping', () => {
    it('matches common headers once each', () => {
        const m = guessMapping(['First Name', 'Last Name', 'DOB', 'E-mail', 'Cell', 'Primary Hospital', 'Postal Code', 'Parent/Guardian', 'Relationship']);
        expect(m).toMatchObject({ firstName: 'First Name', lastName: 'Last Name', dateOfBirth: 'DOB', email: 'E-mail', phone: 'Cell', hospital: 'Primary Hospital', postalCode: 'Postal Code', guardianName: 'Parent/Guardian', guardianRelationship: 'Relationship' });
    });
});

describe('dates', () => {
    it('detects day-first files and reads many formats', () => {
        expect(detectDateOrder(['25/12/2010', '03/04/2012']).order).toBe('dmy');
        expect(parseImportDate('03/04/2012', 'dmy')).toBe('2012-04-03');
        expect(parseImportDate('03/04/2012', 'mdy')).toBe('2012-03-04');
        expect(parseImportDate('2010-05-01', 'mdy')).toBe('2010-05-01');
        expect(parseImportDate('May 1, 2010', 'mdy')).toBe('2010-05-01');
        expect(parseImportDate('1 May 2010', 'mdy')).toBe('2010-05-01');
        expect(parseImportDate(40299, 'mdy')).toBe('2010-05-01');
        expect(parseImportDate('31/02/2010', 'dmy')).toBeNull();
    });
});

describe('buildImportRow', () => {
    it('cleans names, flags problems and reads the guardian', () => {
        const row = buildImportRow(
            { 'First Name': 'JANE', 'Last Name': 'doe', DOB: 'not sure', Email: 'bad@', Parent: 'mary doe', Rel: 'Mother' },
            1,
            { firstName: 'First Name', lastName: 'Last Name', dateOfBirth: 'DOB', email: 'Email', guardianName: 'Parent', guardianRelationship: 'Rel' },
            'mdy'
        );
        expect(row.fullName).toBe('Jane Doe');
        expect(row.dateOfBirth).toBeUndefined();
        expect(row.email).toBeUndefined();
        expect(row.warnings.length).toBe(2);
        expect(row.guardian).toEqual({ fullName: 'Mary Doe', relationship: 'parent', phone: undefined, email: undefined });
        expect(relationshipFromText('Legal guardian')).toBe('guardian');
    });
});
