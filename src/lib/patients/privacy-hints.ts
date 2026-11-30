/**
 * Gentle, non-blocking hints shown while a coordinator writes interaction
 * notes. They never stop a save; they only point out things that usually do
 * not need to be written down.
 */
export interface PrivacyHint {
    id: string;
    message: string;
}

const CHECKS: Array<{ id: string; test: RegExp; message: string }> = [
    { id: 'health_card', test: /\b\d{4}[\s-]?\d{3}[\s-]?\d{3}(?:[\s-]?[A-Z]{2})?\b/i, message: 'This looks like a health card number. It usually does not need to be in notes.' },
    { id: 'sin', test: /\b\d{3}[\s-]\d{3}[\s-]\d{3}\b/, message: 'This looks like a Social Insurance Number. Please leave it out.' },
    { id: 'dob', test: /\b(born|d\.?o\.?b\.?|date of birth)\b/i, message: 'Date of birth is already on the profile, so it does not need repeating here.' },
    { id: 'meds', test: /\b\d+\s?(mg|mcg|ml)\b/i, message: 'Medication doses are clinical details. A short summary like "discussed medication access" is usually enough.' },
];

export function privacyHints(text: string): PrivacyHint[] {
    if (!text || text.length < 6) return [];
    return CHECKS.filter(c => c.test.test(text)).map(({ id, message }) => ({ id, message }));
}
