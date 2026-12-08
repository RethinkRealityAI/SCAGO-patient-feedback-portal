import { describe, expect, it } from 'vitest';
import { buildImportRow, detectDateOrder, guessMapping, parseImportDate, relationshipFromText, splitContact, supportTypeFromText } from './import';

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

describe('coordinator tracker files', () => {
    const headers = ['Patient / Client Name', 'Contact Information', 'Date of Interaction', 'Brief Notes / Support Provided', 'Referral Source', 'Consent Provided', 'Consent Form Completed', 'Support Category', 'Additional Support ', 'Follow-Up Needed', 'Follow-Up Date', 'PRIVATE / INTERNAL USE'];

    it('matches every tracker column to its own field', () => {
        expect(guessMapping(headers)).toEqual({
            fullName: 'Patient / Client Name',
            contact: 'Contact Information',
            interactionDate: 'Date of Interaction',
            interactionNotes: 'Brief Notes / Support Provided',
            referralSource: 'Referral Source',
            consent: 'Consent Provided',
            consentForm: 'Consent Form Completed',
            supportCategory: 'Support Category',
            additionalSupport: 'Additional Support ',
            followUpNeeded: 'Follow-Up Needed',
            followUpDate: 'Follow-Up Date',
            notes: 'PRIVATE / INTERNAL USE',
        });
    });

    it('splits a combined contact cell', () => {
        expect(splitContact('(519) 555-0123')).toEqual({ phone: '(519) 555-0123', email: undefined, rest: undefined });
        expect(splitContact('Sam@Example.com / 519-555-0123').email).toBe('sam@example.com');
        expect(splitContact('Sam@Example.com / 519-555-0123').phone).toBe('519-555-0123');
        expect(splitContact('call mother').phone).toBeUndefined();
    });

    it('maps support categories to the portal list', () => {
        expect(supportTypeFromText('SCAGO Resources & Services')).toBe('Info about SCAGO and services');
        expect(supportTypeFromText('Legal Support/Immigration Support')).toBe('Immigration or legal support');
        expect(supportTypeFromText('System Navigation')).toBe('System navigation');
        expect(supportTypeFromText('Resource Navigation')).toBe('Resource navigation');
        expect(supportTypeFromText('Patient Advocacy')).toBe('Advocacy support');
        expect(supportTypeFromText('Social Prescribing')).toBe('Social prescribing (basic needs food, clothing, housing)');
        expect(supportTypeFromText('Something new')).toBe('Other');
    });

    it('turns a tracker row into a person plus one logged interaction', () => {
        const mapping = guessMapping(headers);
        const row = buildImportRow({
            'Patient / Client Name': 'test person',
            'Contact Information': '519-555-0123',
            'Date of Interaction': 46000,
            'Brief Notes / Support Provided': 'Shared clinic info',
            'Referral Source': 'Hospital Referral',
            'Consent Provided': 'Yes',
            'Consent Form Completed': 'Pending',
            'Support Category': 'System Navigation',
            'Additional Support ': 'Help with a long benefits application and transport',
            'Follow-Up Needed': 'Yes',
            'Follow-Up Date': 'after the next clinic',
            'PRIVATE / INTERNAL USE': 'internal',
        }, 1, mapping, 'mdy');
        expect(row.fullName).toBe('Test Person');
        expect(row.phone).toBe('519-555-0123');
        expect(row.consentOnFile).toBe(false);
        expect(row.warnings).toContain('Consent given but the form is not completed yet');
        expect(row.referralSource).toBe('Hospital Referral');
        expect(row.notes).toBe('internal');
        expect(row.interaction).toMatchObject({ date: '2025-12-09', supportTypes: ['System navigation'], outcome: 'Follow-up needed' });
        expect(row.interaction?.notes).toContain('Shared clinic info');
        expect(row.interaction?.notes).toContain('Additional support: Help with a long benefits application');
        expect(row.interaction?.notes).toContain('Follow-up: after the next clinic');
    });

    it('keeps notes without a date off the timeline and says so', () => {
        const mapping = guessMapping(headers);
        const row = buildImportRow({ 'Patient / Client Name': 'Ann Lee', 'Brief Notes / Support Provided': 'Called', 'Date of Interaction': '' }, 2, mapping, 'mdy');
        expect(row.interaction).toBeUndefined();
        expect(row.warnings.some(w => w.includes('no date'))).toBe(true);
        expect(row.notes).toBe('Called');
    });
});

it('ignores blank header cells', () => {
    // eslint-disable-next-line no-sparse-arrays
    expect(guessMapping(['Name', '', undefined as unknown as string, 'Phone'])).toEqual({ fullName: 'Name', phone: 'Phone' });
});
