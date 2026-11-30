import { describe, expect, it } from 'vitest';
import { ageFrom, formatDateOnly, fromDateInput, isPlaceholderDob, toDateInput } from './dates';

describe('date-only fields', () => {
    it('reads UTC-midnight and local-noon values as the same day', () => {
        expect(toDateInput(new Date('2010-05-01'))).toBe('2010-05-01');
        expect(toDateInput(fromDateInput('2010-05-01'))).toBe('2010-05-01');
        expect(formatDateOnly('2010-05-01')).toBe('May 1, 2010');
        expect(formatDateOnly(undefined)).toBe('—');
    });
    it('computes age without day drift', () => {
        expect(ageFrom('2010-05-01', new Date(2020, 4, 1))).toBe(10);
        expect(ageFrom('2010-05-02', new Date(2020, 4, 1))).toBe(9);
    });
    it('spots the old Jan 1 placeholder only on consent records', () => {
        expect(isPlaceholderDob(new Date('2000-01-01'), true)).toBe(true);
        expect(isPlaceholderDob(new Date('2000-01-01'), false)).toBe(false);
    });
});

import { privacyHints } from './privacy-hints';

describe('privacyHints', () => {
    it('nudges on ID numbers and doses but not ordinary notes', () => {
        expect(privacyHints('Called mom, OHIP 1234-567-890 AB').map(h => h.id)).toContain('health_card');
        expect(privacyHints('Takes 500 mg hydroxyurea').map(h => h.id)).toContain('meds');
        expect(privacyHints('Helped with ODSP application and food bank referral')).toEqual([]);
    });
});
