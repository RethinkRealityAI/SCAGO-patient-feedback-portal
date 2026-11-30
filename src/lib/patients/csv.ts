/**
 * Safe CSV output for patient exports.
 * - Quotes every cell and doubles embedded quotes (the old export broke on a
 *   name like `Jane "JJ" Doe` or a note with a quote in it).
 * - Neutralises spreadsheet formulas: a cell starting with = + - @ (or a tab
 *   or carriage return) is prefixed with an apostrophe, so opening an export
 *   in Excel can't run a formula hidden in a patient field.
 * - Starts with a UTF-8 BOM so Excel shows accents (é, ñ) correctly.
 */
export function csvCell(value: unknown): string {
    let text: string;
    if (value === null || value === undefined) text = '';
    else if (value instanceof Date) text = Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
    else if (Array.isArray(value)) text = value.join('; ');
    else text = String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
    const lines = [headers.map(csvCell).join(','), ...rows.map(r => r.map(csvCell).join(','))];
    return '﻿' + lines.join('\r\n');
}
