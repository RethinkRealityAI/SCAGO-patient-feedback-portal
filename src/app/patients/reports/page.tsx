'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ChevronDown, Download, EyeOff, FileText, Loader2, RefreshCw, Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { exportPatientReport, getAllPatients, runPatientReport } from '@/app/patients/actions';
import { CreateReportDialog } from '@/components/patients/CreateReportDialog';
import { usePatientWorkspace } from '@/components/patients/use-workspace';
import { CASE_STATUSES } from '@/types/patient';
import { toDateInput } from '@/lib/patients/dates';
import { DEFAULT_COLUMNS, REPORT_COLUMNS, reportColumnLabel, type CountItem, type ReportColumn, type ReportFilters, type ReportResult } from '@/lib/patients/report';
import { cn } from '@/lib/utils';

type RangeKey = 'this_month' | 'last_month' | 'this_quarter' | 'last_quarter' | 'ytd' | 'last_12' | 'custom';
const RANGE_LABELS: Record<RangeKey, string> = {
    this_month: 'This month', last_month: 'Last month', this_quarter: 'This quarter', last_quarter: 'Last quarter',
    ytd: 'Year to date', last_12: 'Last 12 months', custom: 'Custom dates',
};

function rangeFor(key: RangeKey, now = new Date()): { from: string; to: string } {
    const y = now.getFullYear();
    const m = now.getMonth();
    const d = (yy: number, mm: number, dd: number) => toDateInput(new Date(yy, mm, dd, 12));
    switch (key) {
        case 'last_month': return { from: d(y, m - 1, 1), to: d(y, m, 0) };
        case 'this_quarter': { const q = Math.floor(m / 3) * 3; return { from: d(y, q, 1), to: d(y, m + 1, 0) }; }
        case 'last_quarter': { const q = Math.floor(m / 3) * 3 - 3; return { from: d(y, q, 1), to: d(y, q + 3, 0) }; }
        case 'ytd': return { from: d(y, 0, 1), to: d(y, m, now.getDate()) };
        case 'last_12': return { from: d(y - 1, m, now.getDate() + 1), to: d(y, m, now.getDate()) };
        default: return { from: d(y, m, 1), to: d(y, m + 1, 0) };
    }
}

function MultiPick({ label, options, value, onChange }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void }) {
    const [q, setQ] = useState('');
    const shown = options.filter(o => o.toLowerCase().includes(q.toLowerCase()));
    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button variant="outline" className="w-full justify-between font-normal">
                    <span className="truncate">{value.length === 0 ? `All ${label.toLowerCase()}` : value.length === 1 ? value[0] : `${value.length} ${label.toLowerCase()}`}</span>
                    <ChevronDown className="h-4 w-4 opacity-60" />
                </Button>
            </PopoverTrigger>
            <PopoverContent className="w-72 p-2" align="start">
                {options.length > 8 && <Input value={q} onChange={e => setQ(e.target.value)} placeholder={`Search ${label.toLowerCase()}`} className="mb-2 h-8" />}
                <div className="max-h-64 space-y-0.5 overflow-y-auto">
                    {shown.map(o => (
                        <label key={o} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted">
                            <Checkbox checked={value.includes(o)} onCheckedChange={c => onChange(c ? [...value, o] : value.filter(v => v !== o))} />
                            <span className="truncate">{o}</span>
                        </label>
                    ))}
                    {shown.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground">No matches</p>}
                </div>
                {value.length > 0 && <Button variant="ghost" size="sm" className="mt-1 w-full" onClick={() => onChange([])}>Clear</Button>}
            </PopoverContent>
        </Popover>
    );
}

function Bars({ title, items, empty }: { title: string; items: CountItem[]; empty: string }) {
    const max = Math.max(1, ...items.map(i => i.count));
    return (
        <div>
            <h3 className="mb-2 text-sm font-medium">{title}</h3>
            {items.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : (
                <ul className="space-y-1.5">
                    {items.slice(0, 8).map(i => (
                        <li key={i.label} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.5rem] items-center gap-2 text-sm">
                            <span className="truncate" title={i.label}>{i.label}</span>
                            <span className="h-2 rounded-full bg-muted"><span className="block h-2 rounded-full bg-primary/80" style={{ width: `${(i.count / max) * 100}%` }} /></span>
                            <span className="text-right tabular-nums text-muted-foreground">{i.count}</span>
                        </li>
                    ))}
                    {items.length > 8 && <li className="text-xs text-muted-foreground">+ {items.length - 8} more in the export</li>}
                </ul>
            )}
        </div>
    );
}

export default function ReportsPage() {
    const { toast } = useToast();
    const workspace = usePatientWorkspace();
    const [hospitals, setHospitals] = useState<string[]>([]);
    const [rangeKey, setRangeKey] = useState<RangeKey>('this_month');
    const [filters, setFilters] = useState<ReportFilters>(() => ({
        ...rangeFor('this_month'), hospitals: [], regions: [], statuses: ['active'], ageGroup: 'all',
        includeCaregivers: false, onlyContacted: false, deidentify: false, columns: DEFAULT_COLUMNS,
    }));
    const [title, setTitle] = useState('Patient support report');
    const [report, setReport] = useState<ReportResult | null>(null);
    const [loading, setLoading] = useState(true);
    const [exporting, setExporting] = useState<'csv' | 'pdf' | null>(null);

    useEffect(() => {
        getAllPatients().then(res => {
            if (res.success) setHospitals([...new Set(res.data.map(p => p.hospital).filter(Boolean))].sort());
        });
    }, []);

    const set = (patch: Partial<ReportFilters>) => setFilters(f => ({ ...f, ...patch }));

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        const t = setTimeout(async () => {
            const res = await runPatientReport(filters);
            if (cancelled) return;
            if (res.success && res.data) setReport(res.data);
            else toast({ title: 'Could not run the report', description: res.error, variant: 'destructive' });
            setLoading(false);
        }, 350);
        return () => { cancelled = true; clearTimeout(t); };
    }, [filters, toast]);

    const summary = useMemo(() => [
        report?.rangeLabel,
        filters.hospitals.length ? `Hospitals: ${filters.hospitals.join(', ')}` : 'All hospitals',
        filters.regions.length ? `Regions: ${filters.regions.join(', ')}` : 'All regions',
        filters.statuses.length ? `Status: ${filters.statuses.join(', ')}` : 'Any status',
        filters.ageGroup !== 'all' ? (filters.ageGroup === 'paediatric' ? 'Under 18' : '18 and over') : null,
        filters.onlyContacted ? 'Only people contacted in the period' : null,
        filters.deidentify ? 'De-identified' : null,
    ].filter(Boolean).join(' · '), [report, filters]);

    const download = async (format: 'csv' | 'pdf') => {
        setExporting(format);
        const res = await exportPatientReport(filters, format, title, summary);
        setExporting(null);
        if (!res.success || !res.data) { toast({ title: 'Export failed', description: res.error, variant: 'destructive' }); return; }
        const blob = format === 'csv'
            ? new Blob([res.data], { type: 'text/csv;charset=utf-8' })
            : new Blob([Uint8Array.from(atob(res.data), c => c.charCodeAt(0))], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.filename || `report.${format}`;
        a.click();
        URL.revokeObjectURL(url);
        if (!filters.deidentify) toast({ title: 'Report downloaded', description: 'It contains personal information. Store it securely and delete it when you are done.' });
    };

    const toggleColumn = (c: ReportColumn, on: boolean) => set({ columns: on ? REPORT_COLUMNS.map(rc => rc.key).filter(k => k === c || filters.columns.includes(k)) : filters.columns.filter(k => k !== c) });

    return (
        <div className="container mx-auto max-w-7xl space-y-6 py-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                    <Button variant="ghost" size="icon" asChild><Link href="/patients" aria-label="Back to directory"><ArrowLeft className="h-5 w-5" /></Link></Button>
                    <div>
                        <h1 className="text-2xl font-bold tracking-tight">Reports</h1>
                        <p className="text-sm text-muted-foreground">Choose what to include on the left. The preview updates as you go.</p>
                    </div>
                </div>
                <div className="flex flex-wrap gap-2">
                    <CreateReportDialog
                        scope="roster"
                        patientIds={report?.rows.map(r => r.id) || []}
                        defaultHospital={filters.hospitals.length === 1 ? filters.hospitals[0] : undefined}
                        buttonLabel="Monthly program report"
                        buttonVariant="outline"
                        disabled={!report?.rows.length}
                    />
                    <Button variant="outline" onClick={() => download('csv')} disabled={!report || exporting !== null}>
                        {exporting === 'csv' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Table2 className="mr-2 h-4 w-4" />}CSV
                    </Button>
                    <Button onClick={() => download('pdf')} disabled={!report || exporting !== null}>
                        {exporting === 'pdf' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}PDF
                    </Button>
                </div>
            </div>

            <div className="grid gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
                <Card className="h-fit lg:sticky lg:top-4">
                    <CardContent className="space-y-5 p-4">
                        <div className="space-y-1.5">
                            <Label htmlFor="rp-title">Report title</Label>
                            <Input id="rp-title" value={title} onChange={e => setTitle(e.target.value)} />
                        </div>
                        <div className="space-y-1.5">
                            <Label>Time period</Label>
                            <Select value={rangeKey} onValueChange={v => { const k = v as RangeKey; setRangeKey(k); if (k !== 'custom') set(rangeFor(k)); }}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>{(Object.keys(RANGE_LABELS) as RangeKey[]).map(k => <SelectItem key={k} value={k}>{RANGE_LABELS[k]}</SelectItem>)}</SelectContent>
                            </Select>
                            <div className="grid grid-cols-2 gap-2">
                                <Input type="date" aria-label="From" value={filters.from} onChange={e => { setRangeKey('custom'); set({ from: e.target.value }); }} />
                                <Input type="date" aria-label="To" value={filters.to} onChange={e => { setRangeKey('custom'); set({ to: e.target.value }); }} />
                            </div>
                        </div>
                        <div className="space-y-1.5">
                            <Label>Hospitals</Label>
                            <MultiPick label="Hospitals" options={hospitals} value={filters.hospitals} onChange={v => set({ hospitals: v })} />
                        </div>
                        <div className="space-y-1.5">
                            <Label>Regions</Label>
                            <MultiPick label="Regions" options={[...workspace.regions, 'Unknown']} value={filters.regions} onChange={v => set({ regions: v })} />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1.5">
                                <Label>Status</Label>
                                <MultiPick label="Statuses" options={[...CASE_STATUSES]} value={filters.statuses} onChange={v => set({ statuses: v })} />
                            </div>
                            <div className="space-y-1.5">
                                <Label>Age</Label>
                                <Select value={filters.ageGroup} onValueChange={v => set({ ageGroup: v as ReportFilters['ageGroup'] })}>
                                    <SelectTrigger><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="all">All ages</SelectItem>
                                        <SelectItem value="paediatric">Under 18</SelectItem>
                                        <SelectItem value="adult">18 and over</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                        </div>
                        <div className="space-y-3 border-t pt-4">
                            <label className="flex items-center justify-between gap-3 text-sm">Only people contacted in this period<Switch checked={filters.onlyContacted} onCheckedChange={v => set({ onlyContacted: v })} /></label>
                            <label className="flex items-center justify-between gap-3 text-sm">Include caregiver contacts<Switch checked={filters.includeCaregivers} onCheckedChange={v => set({ includeCaregivers: v })} /></label>
                            <label className="flex items-center justify-between gap-3 text-sm">
                                <span className="flex items-center gap-1.5"><EyeOff className="h-4 w-4" />De-identify</span>
                                <Switch checked={filters.deidentify} onCheckedChange={v => set({ deidentify: v })} />
                            </label>
                            {filters.deidentify && <p className="text-xs text-muted-foreground">Names become initials and a number; contact details are left out; ages become under 18 / 18+. Best for funders and partners.</p>}
                        </div>
                        <div className="space-y-1.5 border-t pt-4">
                            <Label>Columns</Label>
                            <div className="grid grid-cols-1 gap-1">
                                {REPORT_COLUMNS.map(c => (
                                    <label key={c.key} className={cn('flex items-center gap-2 text-sm', filters.deidentify && ['email', 'phone', 'linked'].includes(c.key) && 'opacity-50')}>
                                        <Checkbox checked={filters.columns.includes(c.key)} onCheckedChange={v => toggleColumn(c.key, Boolean(v))} disabled={filters.deidentify && ['email', 'phone', 'linked'].includes(c.key)} />
                                        {c.label}
                                    </label>
                                ))}
                            </div>
                        </div>
                    </CardContent>
                </Card>

                <div className="min-w-0 space-y-4">
                    <Card>
                        <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-2">
                            <div className="min-w-0">
                                <CardTitle className="text-lg">{title || 'Patient support report'}</CardTitle>
                                <p className="mt-1 text-xs text-muted-foreground">{summary}</p>
                            </div>
                            {loading && <RefreshCw className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Updating" />}
                        </CardHeader>
                        <CardContent className={cn('space-y-6 transition-opacity', loading && report && 'opacity-60')}>
                            {!report ? (
                                <div className="flex h-48 items-center justify-center text-muted-foreground"><Loader2 className="mr-2 h-5 w-5 animate-spin" />Building preview…</div>
                            ) : (
                                <>
                                    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                                        {([
                                            ['People', report.totals.people],
                                            ['Contacted', report.totals.contacted],
                                            ['Interactions', report.totals.interactions],
                                            ['New in period', report.totals.newPeople],
                                            ['Follow-ups due', report.totals.followUpsDue],
                                            ['Consent missing', report.totals.consentMissing],
                                        ] as Array<[string, number]>).map(([label, value]) => (
                                            <div key={label} className="rounded-lg border p-3">
                                                <div className="text-2xl font-semibold tabular-nums">{value}</div>
                                                <div className="text-xs text-muted-foreground">{label}</div>
                                            </div>
                                        ))}
                                    </div>
                                    <div className="grid gap-6 md:grid-cols-2">
                                        <Bars title="By hospital" items={report.byHospital} empty="No people match." />
                                        <Bars title="By region" items={report.byRegion} empty="No people match." />
                                        <Bars title="Support given" items={report.bySupportType} empty="No support logged in this period." />
                                        <Bars title="Interactions by month" items={report.byMonth} empty="No interactions in this period." />
                                    </div>
                                </>
                            )}
                        </CardContent>
                    </Card>

                    {report && (
                        <Card>
                            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                                <CardTitle className="flex items-center gap-2 text-base"><FileText className="h-4 w-4" />People in this report <Badge variant="secondary">{report.rows.length}</Badge></CardTitle>
                                {report.rows.length > 50 && <span className="text-xs text-muted-foreground">Showing the first 50. Exports include everyone.</span>}
                            </CardHeader>
                            <CardContent className="overflow-x-auto p-0">
                                {report.rows.length === 0 ? (
                                    <p className="py-10 text-center text-sm text-muted-foreground">No one matches these filters.</p>
                                ) : (
                                    <table className="w-full text-sm">
                                        <thead className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                                            <tr>{report.columns.map(c => <th key={c} className="whitespace-nowrap px-3 py-2 font-medium">{reportColumnLabel(c)}</th>)}</tr>
                                        </thead>
                                        <tbody>
                                            {report.rows.slice(0, 50).map(r => (
                                                <tr key={r.id} className="border-b last:border-0">
                                                    {report.columns.map(c => (
                                                        <td key={c} className="max-w-[16rem] truncate px-3 py-2" title={String(r.values[c] ?? '')}>
                                                            {c === 'name' && !filters.deidentify ? <Link href={`/patients/${r.id}`} className="hover:underline">{r.values[c]}</Link> : r.values[c]}
                                                        </td>
                                                    ))}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                )}
                            </CardContent>
                        </Card>
                    )}
                </div>
            </div>
        </div>
    );
}
