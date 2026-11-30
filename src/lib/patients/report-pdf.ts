/**
 * PDF version of a patient report (pdf-lib, standard fonts). Landscape
 * letter: a summary page with headline figures and breakdowns, then the table.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { reportColumnLabel, type CountItem, type ReportResult } from './report';

const W = 792;
const H = 612;
const M = 40;
const RED = rgb(0.784, 0.149, 0.165);
const INK = rgb(0.11, 0.1, 0.09);
const MUTED = rgb(0.42, 0.4, 0.38);
const LINE = rgb(0.86, 0.85, 0.83);

/** Standard PDF fonts only cover WinAnsi; swap anything else for a close character. */
function safe(text: string, font: PDFFont): string {
    const out = String(text ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-');
    return [...out].map(ch => { try { font.encodeText(ch); return ch; } catch { return '?'; } }).join('');
}

function fit(text: string, font: PDFFont, size: number, width: number): string {
    let t = safe(text, font);
    if (font.widthOfTextAtSize(t, size) <= width) return t;
    while (t.length > 1 && font.widthOfTextAtSize(`${t}...`, size) > width) t = t.slice(0, -1);
    return `${t}...`;
}

export async function generatePatientReportPdf(report: ReportResult, meta: { title: string; filtersSummary: string; generatedBy: string; deidentified: boolean }): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    doc.setTitle(meta.title);
    doc.setProducer('SCAGO Patient Portal');
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const pages: PDFPage[] = [];
    const newPage = () => { const p = doc.addPage([W, H]); pages.push(p); return p; };

    // --- Summary page ---
    let page = newPage();
    page.drawRectangle({ x: 0, y: H - 64, width: W, height: 64, color: RED });
    page.drawText(safe(meta.title, bold), { x: M, y: H - 40, size: 18, font: bold, color: rgb(1, 1, 1) });
    page.drawText(safe(report.rangeLabel, font), { x: M, y: H - 56, size: 10, font, color: rgb(1, 1, 1) });
    let y = H - 90;
    page.drawText(fit(meta.filtersSummary, font, 9, W - 2 * M), { x: M, y, size: 9, font, color: MUTED });
    y -= 30;

    const kpis: Array<[string, number]> = [
        ['People', report.totals.people],
        ['Contacted in period', report.totals.contacted],
        ['Interactions', report.totals.interactions],
        ['New in period', report.totals.newPeople],
        ['Follow-ups due', report.totals.followUpsDue],
        ['Consent missing', report.totals.consentMissing],
    ];
    const kw = (W - 2 * M - 5 * 10) / 6;
    kpis.forEach(([label, value], i) => {
        const x = M + i * (kw + 10);
        page.drawRectangle({ x, y: y - 44, width: kw, height: 52, borderColor: LINE, borderWidth: 1 });
        page.drawText(String(value), { x: x + 10, y: y - 18, size: 20, font: bold, color: INK });
        page.drawText(fit(label, font, 8, kw - 20), { x: x + 10, y: y - 34, size: 8, font, color: MUTED });
    });
    y -= 76;

    const block = (title: string, items: CountItem[], x: number, top: number, width: number) => {
        page.drawText(safe(title, bold), { x, y: top, size: 10, font: bold, color: INK });
        let yy = top - 16;
        const max = Math.max(1, ...items.map(i => i.count));
        items.slice(0, 10).forEach(item => {
            page.drawText(fit(item.label, font, 8, width * 0.45), { x, y: yy, size: 8, font, color: INK });
            const bw = (width * 0.42) * (item.count / max);
            page.drawRectangle({ x: x + width * 0.47, y: yy - 1, width: Math.max(1, bw), height: 7, color: RED, opacity: 0.75 });
            page.drawText(String(item.count), { x: x + width * 0.47 + bw + 4, y: yy, size: 8, font, color: MUTED });
            yy -= 13;
        });
        if (!items.length) page.drawText('None in this period', { x, y: yy, size: 8, font, color: MUTED });
        if (items.length > 10) page.drawText(`+ ${items.length - 10} more`, { x, y: yy, size: 8, font, color: MUTED });
    };
    const colW = (W - 2 * M - 20) / 2;
    block('By hospital', report.byHospital, M, y, colW);
    block('By region', report.byRegion, M + colW + 20, y, colW);
    y -= 165;
    block('Support given', report.bySupportType, M, y, colW);
    block('Interaction types', report.byInteractionType, M + colW + 20, y, colW);

    // --- Table pages ---
    const cols = report.columns;
    const weights = cols.map(c => (c === 'name' || c === 'supportTypes' || c === 'hospital' || c === 'needs' || c === 'linked' || c === 'email' ? 2 : 1));
    const total = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map(w => (W - 2 * M) * (w / total));
    const header = () => {
        page = newPage();
        page.drawText(safe(`${meta.title} - people (${report.rows.length})`, bold), { x: M, y: H - M, size: 11, font: bold, color: INK });
        let x = M;
        const hy = H - M - 22;
        page.drawRectangle({ x: M, y: hy - 4, width: W - 2 * M, height: 16, color: rgb(0.96, 0.95, 0.94) });
        cols.forEach((c, i) => { page.drawText(fit(reportColumnLabel(c), bold, 7.5, widths[i] - 6), { x: x + 3, y: hy, size: 7.5, font: bold, color: INK }); x += widths[i]; });
        return hy - 16;
    };
    if (report.rows.length) {
        let ty = header();
        report.rows.forEach((row, r) => {
            if (ty < M + 20) ty = header();
            if (r % 2 === 1) page.drawRectangle({ x: M, y: ty - 4, width: W - 2 * M, height: 14, color: rgb(0.985, 0.98, 0.975) });
            let x = M;
            cols.forEach((c, i) => {
                page.drawText(fit(String(row.values[c] ?? ''), font, 7.5, widths[i] - 6), { x: x + 3, y: ty, size: 7.5, font, color: INK });
                x += widths[i];
            });
            ty -= 14;
        });
    }

    const footer = meta.deidentified ? 'De-identified report' : 'Confidential: contains personal information. Store securely and share only with people who need it.';
    pages.forEach((p, i) => {
        p.drawLine({ start: { x: M, y: 28 }, end: { x: W - M, y: 28 }, thickness: 0.5, color: LINE });
        p.drawText(safe(`${footer}  Generated by ${meta.generatedBy} on ${new Date().toISOString().slice(0, 10)}`, font), { x: M, y: 16, size: 7, font, color: MUTED });
        p.drawText(`Page ${i + 1} of ${pages.length}`, { x: W - M - 50, y: 16, size: 7, font, color: MUTED });
    });
    return doc.save();
}
