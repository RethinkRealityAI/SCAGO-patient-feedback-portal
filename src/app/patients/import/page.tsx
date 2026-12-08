'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import Papa from 'papaparse';
import { AlertTriangle, ArrowLeft, CheckCircle2, FileSpreadsheet, Loader2, MessageSquareText, Upload, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { commitImport, previewImport, type ImportDecision, type ImportPreviewRow } from '@/app/patients/actions';
import {
    IMPORT_FIELDS, buildImportRow, detectDateOrder, guessMapping, type ColumnMapping, type DateOrder, type ImportField, type ImportRow,
} from '@/lib/patients/import';
import { cn } from '@/lib/utils';
import { usePatientWorkspace } from '@/components/patients/use-workspace';

type Step = 'upload' | 'map' | 'review' | 'done';
type Action = ImportDecision['action'];
const NONE = '__none__';
const AUTO = '__auto__';
const STEPS: Array<{ key: Step; label: string }> = [
    { key: 'upload', label: 'Upload' }, { key: 'map', label: 'Match columns' }, { key: 'review', label: 'Review' }, { key: 'done', label: 'Done' },
];

async function readFile(file: File): Promise<{ headers: string[]; rows: Record<string, unknown>[] }> {
    if (/\.(xlsx|xls)$/i.test(file.name)) {
        const XLSX = await import('xlsx');
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: true });
        // Array.from fills the holes an empty header cell leaves (map() would skip them).
        const headers = Array.from(XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 })[0] || [], v => (v === null || v === undefined ? '' : String(v)));
        return { headers, rows };
    }
    return new Promise((resolve, reject) => {
        Papa.parse<Record<string, unknown>>(file, {
            header: true,
            skipEmptyLines: 'greedy',
            complete: (res) => resolve({ headers: res.meta.fields || [], rows: res.data }),
            error: reject,
        });
    });
}

export default function ImportPatientsPage() {
    const { toast } = useToast();
    const workspace = usePatientWorkspace();
    const [fileRegion, setFileRegion] = useState<string>(AUTO);
    const inputRef = useRef<HTMLInputElement>(null);
    const [step, setStep] = useState<Step>('upload');
    const [fileName, setFileName] = useState('');
    const [headers, setHeaders] = useState<string[]>([]);
    const [raw, setRaw] = useState<Record<string, unknown>[]>([]);
    const [mapping, setMapping] = useState<ColumnMapping>({});
    const [dateOrder, setDateOrder] = useState<DateOrder>('mdy');
    const [dateAmbiguous, setDateAmbiguous] = useState(false);
    const [rows, setRows] = useState<ImportRow[]>([]);
    const [preview, setPreview] = useState<Record<number, ImportPreviewRow>>({});
    const [actions, setActions] = useState<Record<number, { action: Action; existingId?: string }>>({});
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<{ created: number; updated: number; skipped: number; interactions: number } | null>(null);
    const [filter, setFilter] = useState<'all' | 'attention'>('attention');

    const onFile = async (file: File | undefined) => {
        if (!file) return;
        if (file.size > 10 * 1024 * 1024) { toast({ title: 'File too large', description: 'Use a file under 10 MB.', variant: 'destructive' }); return; }
        try {
            const parsed = await readFile(file);
            if (!parsed.rows.length) { toast({ title: 'No rows found', description: 'Check that the first row has column names.', variant: 'destructive' }); return; }
            setFileName(file.name);
            setHeaders(parsed.headers.filter(Boolean));
            setRaw(parsed.rows);
            const m = guessMapping(parsed.headers);
            setMapping(m);
            const dateCol = m.dateOfBirth || m.interactionDate;
            if (dateCol) {
                const det = detectDateOrder(parsed.rows.slice(0, 500).map(r => String(r[dateCol as string] ?? '')));
                setDateOrder(det.order);
                setDateAmbiguous(det.ambiguous);
            }
            setStep('map');
        } catch {
            toast({ title: 'Could not read the file', description: 'Save it as CSV or Excel (.xlsx) and try again.', variant: 'destructive' });
        }
    };

    const hasName = Boolean(mapping.fullName || (mapping.firstName && mapping.lastName) || mapping.firstName);

    const check = async () => {
        setBusy(true);
        const built = raw.map((r, i) => buildImportRow(r, i + 1, mapping, dateOrder));
        const res = await previewImport(built);
        setBusy(false);
        if (!res.success) { toast({ title: 'Could not check the file', description: res.error, variant: 'destructive' }); return; }
        const byRow = Object.fromEntries(res.data.map(p => [p.rowNumber, p]));
        setRows(built);
        setPreview(byRow);
        setActions(Object.fromEntries(built.map(r => {
            const p = byRow[r.rowNumber];
            const exact = p?.duplicates.find(d => d.strength === 'exact');
            if (r.errors.length || p?.sameAsRow) return [r.rowNumber, { action: 'skip' as Action }];
            if (exact) return [r.rowNumber, { action: 'update' as Action, existingId: exact.id }];
            return [r.rowNumber, { action: 'create' as Action }];
        })));
        setStep('review');
    };

    const needsAttention = (r: ImportRow) => {
        const p = preview[r.rowNumber];
        const regionSet = p?.region.confidence === 'certain' || (workspace.isSuperAdmin && fileRegion !== AUTO);
        return r.errors.length > 0 || r.warnings.length > 0 || Boolean(p?.duplicates.length) || Boolean(p?.sameAsRow) || !regionSet;
    };
    const shown = useMemo(() => (filter === 'attention' ? rows.filter(needsAttention) : rows), [rows, filter, preview]); // eslint-disable-line react-hooks/exhaustive-deps
    const counts = useMemo(() => {
        const c = { create: 0, update: 0, skip: 0 };
        Object.values(actions).forEach(a => { c[a.action] += 1; });
        return c;
    }, [actions]);

    const unplacedNew = rows.filter(r => actions[r.rowNumber]?.action === 'create' && preview[r.rowNumber]?.region.confidence !== 'certain').length;

    const save = async () => {
        setBusy(true);
        const res = await commitImport(
            rows.map(r => ({ row: r, action: actions[r.rowNumber]?.action || 'skip', existingId: actions[r.rowNumber]?.existingId })),
            { region: workspace.isSuperAdmin && fileRegion !== AUTO ? fileRegion : undefined }
        );
        setBusy(false);
        if (!res.success) { toast({ title: 'Import failed', description: res.error, variant: 'destructive' }); return; }
        setResult({ created: res.created, updated: res.updated, skipped: res.skipped, interactions: res.interactions || 0 });
        setStep('done');
    };

    const stepIndex = STEPS.findIndex(s => s.key === step);

    return (
        <div className="container mx-auto max-w-6xl space-y-6 py-6">
            <div className="flex items-center gap-3">
                <Button variant="ghost" size="icon" asChild><Link href="/patients" aria-label="Back to directory"><ArrowLeft className="h-5 w-5" /></Link></Button>
                <div>
                    <h1 className="text-2xl font-bold tracking-tight">Import people from a spreadsheet</h1>
                    <p className="text-sm text-muted-foreground">Names are tidied, duplicates are caught and regions are set for you. Nothing is saved until you confirm.</p>
                </div>
            </div>

            <ol className="flex flex-wrap gap-2 text-sm" aria-label="Import steps">
                {STEPS.map((s, i) => (
                    <li key={s.key} className={cn('flex items-center gap-2 rounded-full border px-3 py-1', i === stepIndex ? 'border-primary bg-primary/5 font-medium' : i < stepIndex ? 'text-muted-foreground' : 'text-muted-foreground/60')} aria-current={i === stepIndex ? 'step' : undefined}>
                        <span className="tabular-nums">{i + 1}</span>{s.label}
                    </li>
                ))}
            </ol>

            {step === 'upload' && (
                <Card>
                    <CardContent className="p-6">
                        <button
                            type="button"
                            onClick={() => inputRef.current?.click()}
                            onDragOver={e => e.preventDefault()}
                            onDrop={e => { e.preventDefault(); onFile(e.dataTransfer.files?.[0]); }}
                            className="flex w-full flex-col items-center gap-3 rounded-lg border-2 border-dashed p-12 text-center transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                            <Upload className="h-8 w-8 text-muted-foreground" />
                            <span className="font-medium">Drop a CSV or Excel file here, or click to choose</span>
                            <span className="text-sm text-muted-foreground">First row should be column names. Up to 2,000 people at a time.</span>
                        </button>
                        <input ref={inputRef} type="file" accept=".csv,.xlsx,.xls,text/csv" className="hidden" onChange={e => onFile(e.target.files?.[0])} />
                        <p className="mt-4 text-xs text-muted-foreground">The file is read in your browser. Only the rows you confirm are saved, and the import is recorded in the audit log.</p>
                    </CardContent>
                </Card>
            )}

            {step === 'map' && (
                <Card>
                    <CardHeader>
                        <CardTitle className="flex items-center gap-2 text-lg"><FileSpreadsheet className="h-5 w-5" />{fileName}</CardTitle>
                        <CardDescription>{raw.length} rows. We matched the columns we recognised; check them and fill in any gaps.</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-5">
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            {IMPORT_FIELDS.map(f => (
                                <div key={f.key} className="space-y-1">
                                    <Label className="text-xs">{f.label}</Label>
                                    <Select value={mapping[f.key] || NONE} onValueChange={v => setMapping(m => ({ ...m, [f.key as ImportField]: v === NONE ? undefined : v }))}>
                                        <SelectTrigger className={cn('h-9', mapping[f.key] && 'border-primary/50')}><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value={NONE}>Not in this file</SelectItem>
                                            {headers.map(h => <SelectItem key={h} value={h}>{h}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                            ))}
                        </div>
                        {(mapping.dateOfBirth || mapping.interactionDate) && (
                            <div className={cn('flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm', dateAmbiguous && 'border-amber-300 bg-amber-50 dark:bg-amber-950/40')}>
                                {dateAmbiguous && <AlertTriangle className="h-4 w-4 text-amber-600" />}
                                <span>Dates in this file are written</span>
                                <Select value={dateOrder} onValueChange={v => setDateOrder(v as DateOrder)}>
                                    <SelectTrigger className="h-8 w-56"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="mdy">Month / Day / Year (05/01/2010)</SelectItem>
                                        <SelectItem value="dmy">Day / Month / Year (01/05/2010)</SelectItem>
                                        <SelectItem value="ymd">Year-Month-Day (2010-05-01)</SelectItem>
                                    </SelectContent>
                                </Select>
                                <span className="text-muted-foreground">Example from the file: {(() => { const col = (mapping.dateOfBirth || mapping.interactionDate) as string; const v = raw.find(r => r[col])?.[col]; return typeof v === 'number' ? 'a spreadsheet date (read automatically)' : String(v ?? '—'); })()}</span>
                            </div>
                        )}
                        {workspace.isSuperAdmin && (
                            <div className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
                                <span>Region for new people in this file</span>
                                <Select value={fileRegion} onValueChange={setFileRegion}>
                                    <SelectTrigger className="h-8 w-64" aria-label="Region for new people in this file"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value={AUTO}>Work it out from each person&apos;s city</SelectItem>
                                        {workspace.regions.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                                    </SelectContent>
                                </Select>
                                <span className="text-muted-foreground">Use this for one coordinator&apos;s tracker, so everyone lands in their region instead of the review queue.</span>
                            </div>
                        )}
                        {(mapping.interactionNotes || mapping.interactionDate) && (
                            <p className="flex items-start gap-2 rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">
                                <MessageSquareText className="mt-0.5 h-4 w-4 shrink-0" />
                                Rows with an interaction date are also logged as an interaction in the person&apos;s history, with the notes, support category and follow-up.
                            </p>
                        )}
                        <div className="flex justify-between gap-2 border-t pt-4">
                            <Button variant="ghost" onClick={() => setStep('upload')}>Choose another file</Button>
                            <Button onClick={check} disabled={!hasName || busy}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Check {raw.length} rows</Button>
                        </div>
                        {!hasName && <p className="text-right text-sm text-destructive">Match a name column to continue.</p>}
                    </CardContent>
                </Card>
            )}

            {step === 'review' && (
                <Card>
                    <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
                        <div>
                            <CardTitle className="text-lg">Review before saving</CardTitle>
                            <CardDescription>
                                <span className="font-medium text-foreground">{counts.create}</span> new · <span className="font-medium text-foreground">{counts.update}</span> fill in existing · <span className="font-medium text-foreground">{counts.skip}</span> skipped
                            </CardDescription>
                        </div>
                        <div className="flex gap-2">
                            <Select value={filter} onValueChange={v => setFilter(v as 'all' | 'attention')}>
                                <SelectTrigger className="w-52"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="attention">Needs a look ({rows.filter(needsAttention).length})</SelectItem>
                                    <SelectItem value="all">All rows ({rows.length})</SelectItem>
                                </SelectContent>
                            </Select>
                            <Button onClick={save} disabled={busy || counts.create + counts.update === 0}>
                                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save {counts.create + counts.update}
                            </Button>
                        </div>
                    </CardHeader>
                    {workspace.isSuperAdmin && fileRegion === AUTO && unplacedNew > 0 && (
                        <div className="mx-6 mb-4 flex flex-wrap items-center gap-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:bg-amber-950/30">
                            <span>{unplacedNew} new {unplacedNew === 1 ? 'person has' : 'people have'} no clear region and will wait in the review queue. If this file is one region&apos;s tracker, place them now:</span>
                            <Select value={fileRegion} onValueChange={setFileRegion}>
                                <SelectTrigger className="h-8 w-48 bg-background" aria-label="Region for new people in this file"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value={AUTO}>Leave for review</SelectItem>
                                    {workspace.regions.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                                </SelectContent>
                            </Select>
                        </div>
                    )}
                    <CardContent className="p-0">
                        {shown.length === 0 ? (
                            <p className="py-10 text-center text-sm text-muted-foreground">Every row looks good. Switch to &quot;All rows&quot; to see them.</p>
                        ) : (
                            <ul className="divide-y">
                                {shown.map(r => {
                                    const p = preview[r.rowNumber];
                                    const a = actions[r.rowNumber];
                                    const setA = (next: { action: Action; existingId?: string }) => setActions(s => ({ ...s, [r.rowNumber]: next }));
                                    return (
                                        <li key={r.rowNumber} className="grid gap-3 p-4 md:grid-cols-[3rem_minmax(0,1.3fr)_minmax(0,1.6fr)_13rem] md:items-start">
                                            <span className="text-xs text-muted-foreground tabular-nums">Row {r.rowNumber}</span>
                                            <div className="min-w-0">
                                                <div className="font-medium">{r.fullName || <span className="text-destructive">No name</span>}</div>
                                                <div className="text-xs text-muted-foreground">{[r.dateOfBirth, r.hospital, r.city].filter(Boolean).join(' · ') || 'No other details'}</div>
                                                {r.guardian && <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><Users className="h-3 w-3" />{r.guardian.fullName} will be linked as {r.guardian.relationship.replace('_', ' ')}</div>}
                                                {r.interaction && <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><MessageSquareText className="h-3 w-3" />Interaction on {r.interaction.date}{r.interaction.supportTypes.length ? ` · ${r.interaction.supportTypes.join(', ')}` : ''}</div>}
                                            </div>
                                            <div className="space-y-1 text-xs">
                                                {r.errors.map(e => <p key={e} className="text-destructive">{e}</p>)}
                                                {r.warnings.map(w => <p key={w} className="text-amber-700 dark:text-amber-300">{w}</p>)}
                                                {p?.sameAsRow && <p className="text-amber-700 dark:text-amber-300">Same person as row {p.sameAsRow} in this file</p>}
                                                {p?.duplicates.map(d => (
                                                    <p key={d.id}>
                                                        <Badge variant="outline" className={d.strength === 'exact' ? 'border-rose-300 text-rose-700 dark:text-rose-300' : 'border-amber-300 text-amber-800 dark:text-amber-200'}>{d.strength === 'exact' ? 'Already in directory' : 'Possible match'}</Badge>{' '}
                                                        <Link href={`/patients/${d.id}`} target="_blank" className="underline underline-offset-2">{d.fullName}</Link>
                                                        <span className="text-muted-foreground"> · {d.reasons.join(', ')}</span>
                                                    </p>
                                                ))}
                                                {p && (
                                                    <p className="text-muted-foreground">
                                                        Region: {workspace.isSuperAdmin && fileRegion !== AUTO && a?.action === 'create' ? <span className="text-foreground">{fileRegion}</span> : p.region.confidence === 'certain' ? <span className="text-foreground">{p.region.region}</span> : <span className="text-amber-700 dark:text-amber-300">admin will confirm{p.region.confidence === 'likely' ? ` (likely ${p.region.region})` : ''}</span>}
                                                    </p>
                                                )}
                                            </div>
                                            <Select
                                                value={a?.action === 'update' ? `update:${a.existingId}` : a?.action || 'skip'}
                                                onValueChange={v => (v.startsWith('update:') ? setA({ action: 'update', existingId: v.slice(7) }) : setA({ action: v as Action }))}
                                            >
                                                <SelectTrigger aria-label={`What to do with row ${r.rowNumber}`}><SelectValue /></SelectTrigger>
                                                <SelectContent>
                                                    {!r.errors.length && <SelectItem value="create">Add as new</SelectItem>}
                                                    {p?.duplicates.map(d => <SelectItem key={d.id} value={`update:${d.id}`}>Fill in {d.fullName}</SelectItem>)}
                                                    <SelectItem value="skip">Skip</SelectItem>
                                                </SelectContent>
                                            </Select>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </CardContent>
                </Card>
            )}

            {step === 'done' && result && (
                <Card>
                    <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
                        <CheckCircle2 className="h-10 w-10 text-emerald-600" />
                        <p className="text-lg font-medium">Import finished</p>
                        <p className="text-sm text-muted-foreground">{result.created} added, {result.updated} filled in, {result.skipped} skipped{result.interactions ? `, ${result.interactions} interactions logged` : ''}. Anyone without a clear region is waiting for an administrator to confirm it.</p>
                        <p className="text-xs text-muted-foreground">You can delete {fileName} from your computer now if you no longer need it.</p>
                        <div className="flex gap-2">
                            <Button variant="outline" onClick={() => { setStep('upload'); setRows([]); setRaw([]); setResult(null); }}>Import another file</Button>
                            <Button asChild><Link href="/patients">Go to the directory</Link></Button>
                        </div>
                    </CardContent>
                </Card>
            )}
        </div>
    );
}
