'use client';

import { useEffect, useMemo, useState } from 'react';
import { Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, XAxis, YAxis } from 'recharts';
import { Activity, ArrowDownRight, ArrowUpRight, ChevronDown, FileCheck2, HandHeart, Minus, UserPlus, Users } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart';
import { getPatientActivity } from '@/app/patients/actions';
import { buildOverview, changeLabel, OVERVIEW_RANGES, type ActivityPoint, type OverviewRange, type Slice } from '@/lib/patients/overview';
import type { Patient } from '@/types/patient';
import { cn } from '@/lib/utils';

const OPEN_KEY = 'patients.overview.open';
const RANGE_KEY = 'patients.overview.range';

const CONSENT_COLORS: Record<string, string> = {
    on_file: '#059669',
    not_obtained: '#f59e0b',
    expired: '#e11d48',
    withdrawn: '#64748b',
};
const AGE_COLORS: Record<string, string> = { child: '#0ea5e9', youth: '#8b5cf6', adult: '#c8262a', unknown: '#cbd5e1' };

const activityConfig = {
    interactions: { label: 'Interactions', color: 'hsl(var(--primary))' },
    reached: { label: 'People reached', color: '#0f766e' },
} satisfies ChartConfig;

/** Dashboard-style summary of the people this coordinator supports. */
export function PatientOverview({ patients, loading, onShowMissingConsent, activity: providedActivity }: {
    patients: Patient[];
    loading: boolean;
    onShowMissingConsent?: () => void;
    /** Preloaded activity (previews and tests); skips the server fetch. */
    activity?: ActivityPoint[];
}) {
    const [open, setOpen] = useState(true);
    const [range, setRange] = useState<OverviewRange>('90d');
    const [activity, setActivity] = useState<ActivityPoint[] | null>(providedActivity ?? null);
    const [activityError, setActivityError] = useState(false);

    useEffect(() => {
        try {
            if (localStorage.getItem(OPEN_KEY) === '0') setOpen(false);
            const r = localStorage.getItem(RANGE_KEY);
            if (r && OVERVIEW_RANGES.some(o => o.key === r)) setRange(r as OverviewRange);
        } catch { /* private mode: keep defaults */ }
    }, []);

    useEffect(() => {
        if (loading || providedActivity) return;
        let cancelled = false;
        getPatientActivity().then(res => {
            if (cancelled) return;
            if (res.success) setActivity(res.data);
            else { setActivity([]); setActivityError(true); }
        });
        return () => { cancelled = true; };
    }, [loading, patients.length, providedActivity]);

    const data = useMemo(() => buildOverview(patients, activity || [], range), [patients, activity, range]);
    const busy = loading || activity === null;
    const rangeLabel = OVERVIEW_RANGES.find(r => r.key === range)?.label.toLowerCase() || '';

    const toggle = () => {
        setOpen(o => { try { localStorage.setItem(OPEN_KEY, o ? '0' : '1'); } catch { /* ignore */ } return !o; });
    };
    const pickRange = (r: OverviewRange) => {
        setRange(r);
        try { localStorage.setItem(RANGE_KEY, r); } catch { /* ignore */ }
    };

    const trend = changeLabel(data.interactions, data.previousInteractions);
    const consentPct = data.people ? Math.round((data.consentOnFile / data.people) * 100) : 0;
    const reachedPct = data.active ? Math.round((data.reached / data.active) * 100) : 0;
    const multiRegion = data.regions.filter(r => r.key !== 'Unknown').length > 1;

    return (
        <section aria-labelledby="patients-overview-title" className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <button type="button" onClick={toggle} aria-expanded={open} className="group flex items-center gap-2 text-left">
                    <h2 id="patients-overview-title" className="text-lg font-semibold tracking-tight">Overview</h2>
                    <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition-transform', !open && '-rotate-90')} />
                    <span className="hidden text-sm text-muted-foreground sm:inline">· {data.people} {data.people === 1 ? 'person' : 'people'} we support</span>
                </button>
                {open && (
                    <div role="radiogroup" aria-label="Time period" className="inline-flex rounded-lg border bg-muted/40 p-0.5">
                        {OVERVIEW_RANGES.map(r => (
                            <button
                                key={r.key}
                                type="button"
                                role="radio"
                                aria-checked={range === r.key}
                                onClick={() => pickRange(r.key)}
                                className={cn(
                                    'rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                    range === r.key ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                                )}
                            >
                                {r.short}
                            </button>
                        ))}
                    </div>
                )}
            </div>

            {open && (
                <>
                    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                        <Kpi
                            icon={Activity}
                            label="Interactions logged"
                            value={data.interactions}
                            busy={busy}
                            accent="bg-primary/10 text-primary"
                            foot={trend
                                ? <Trend {...trend} />
                                : <span className="text-muted-foreground">in the {rangeLabel}</span>}
                        />
                        <Kpi
                            icon={HandHeart}
                            label="People reached"
                            value={data.reached}
                            busy={busy}
                            accent="bg-teal-600/10 text-teal-700"
                            foot={<span className="text-muted-foreground">{reachedPct}% of {data.active} active</span>}
                            meter={reachedPct}
                            meterClass="bg-teal-600"
                        />
                        <Kpi
                            icon={UserPlus}
                            label="New people"
                            value={data.newPeople}
                            busy={busy}
                            accent="bg-sky-600/10 text-sky-700"
                            foot={<span className="text-muted-foreground">added in the {rangeLabel}</span>}
                        />
                        <Kpi
                            icon={FileCheck2}
                            label="Consent on file"
                            value={`${consentPct}%`}
                            busy={busy}
                            accent="bg-emerald-600/10 text-emerald-700"
                            foot={<span className="text-muted-foreground">{data.consentOnFile} of {data.people} people</span>}
                            meter={consentPct}
                            meterClass="bg-emerald-600"
                        />
                    </div>

                    <div className="grid gap-3 lg:grid-cols-3">
                        <Card className="lg:col-span-2">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Activity</CardTitle>
                                <CardDescription>Interactions logged and people reached, {rangeLabel}{range === '90d' ? ', by week' : range === '12m' ? ', by month' : ', by day'}.</CardDescription>
                            </CardHeader>
                            <CardContent>
                                {busy ? <ChartSkeleton /> : data.interactions === 0 ? (
                                    <Empty text={activityError ? 'Activity could not be loaded. Refresh to try again.' : `No interactions logged in the ${rangeLabel}.`} />
                                ) : (
                                    <ChartContainer config={activityConfig} className="aspect-auto h-[220px] w-full">
                                        <AreaChart data={data.series} margin={{ left: 0, right: 8, top: 8 }}>
                                            <defs>
                                                <linearGradient id="fillInteractions" x1="0" y1="0" x2="0" y2="1">
                                                    <stop offset="5%" stopColor="var(--color-interactions)" stopOpacity={0.35} />
                                                    <stop offset="95%" stopColor="var(--color-interactions)" stopOpacity={0.02} />
                                                </linearGradient>
                                                <linearGradient id="fillReached" x1="0" y1="0" x2="0" y2="1">
                                                    <stop offset="5%" stopColor="var(--color-reached)" stopOpacity={0.25} />
                                                    <stop offset="95%" stopColor="var(--color-reached)" stopOpacity={0.02} />
                                                </linearGradient>
                                            </defs>
                                            <CartesianGrid vertical={false} strokeDasharray="3 3" />
                                            <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} />
                                            <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={28} />
                                            <ChartTooltip cursor={false} content={<ChartTooltipContent indicator="dot" />} />
                                            <Area dataKey="interactions" type="monotone" stroke="var(--color-interactions)" strokeWidth={2} fill="url(#fillInteractions)" isAnimationActive={false} />
                                            <Area dataKey="reached" type="monotone" stroke="var(--color-reached)" strokeWidth={2} fill="url(#fillReached)" isAnimationActive={false} />
                                        </AreaChart>
                                    </ChartContainer>
                                )}
                                {!busy && data.interactions > 0 && (
                                    <div className="mt-2 flex gap-4 text-xs text-muted-foreground">
                                        <Legend color="hsl(var(--primary))" label="Interactions" />
                                        <Legend color="#0f766e" label="People reached" />
                                    </div>
                                )}
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Consent</CardTitle>
                                <CardDescription>Everyone we support today.</CardDescription>
                            </CardHeader>
                            <CardContent>
                                {busy ? <ChartSkeleton /> : data.people === 0 ? <Empty text="No one in the directory yet." /> : (
                                    <Donut slices={data.consent} colors={CONSENT_COLORS} center={`${consentPct}%`} centerLabel="on file" />
                                )}
                                {!busy && onShowMissingConsent && data.people > data.consentOnFile && (
                                    <Button variant="link" className="h-auto px-0 text-sm" onClick={onShowMissingConsent}>
                                        Show the {data.people - data.consentOnFile} without consent on file
                                    </Button>
                                )}
                            </CardContent>
                        </Card>
                    </div>

                    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                        <BarListCard title="Support given" description={`Across interactions, ${rangeLabel}.`} slices={data.supportTypes} busy={busy} empty="No support types recorded yet." color="bg-primary" />
                        <BarListCard title="How we connected" description={`Interaction types, ${rangeLabel}.`} slices={data.interactionTypes} busy={busy} empty="No interactions in this period." color="bg-teal-600" />
                        {multiRegion
                            ? <BarListCard title="By region" description="Everyone we support today." slices={data.regions} busy={busy} empty="No regions yet." color="bg-sky-600" />
                            : <BarListCard title="Top hospitals" description="Everyone we support today." slices={data.hospitals} busy={busy} empty="No hospitals recorded." color="bg-sky-600" />}
                        <Card>
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Age groups</CardTitle>
                                <CardDescription>Everyone we support today.</CardDescription>
                            </CardHeader>
                            <CardContent>
                                {busy ? <ChartSkeleton short /> : data.people === 0 ? <Empty text="No one in the directory yet." /> : (
                                    <StackedBar slices={data.ages} colors={AGE_COLORS} />
                                )}
                            </CardContent>
                        </Card>
                    </div>
                </>
            )}
        </section>
    );
}

function Kpi({ icon: Icon, label, value, foot, busy, accent, meter, meterClass }: {
    icon: typeof Users;
    label: string;
    value: number | string;
    foot: React.ReactNode;
    busy: boolean;
    accent: string;
    meter?: number;
    meterClass?: string;
}) {
    return (
        <Card className="overflow-hidden">
            <CardContent className="p-4">
                <div className="flex items-start justify-between gap-2">
                    <span className="text-sm text-muted-foreground">{label}</span>
                    <span className={cn('rounded-md p-1.5', accent)}><Icon className="h-4 w-4" /></span>
                </div>
                <div className="mt-1 text-3xl font-semibold tabular-nums tracking-tight">
                    {busy ? <span className="inline-block h-8 w-14 animate-pulse rounded bg-muted" /> : value}
                </div>
                {meter !== undefined && (
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
                        <div className={cn('h-full rounded-full transition-all', meterClass)} style={{ width: `${busy ? 0 : Math.min(100, meter)}%` }} />
                    </div>
                )}
                <div className="mt-2 text-xs">{busy ? <span className="inline-block h-3 w-24 animate-pulse rounded bg-muted" /> : foot}</div>
            </CardContent>
        </Card>
    );
}

function Trend({ text, direction }: { text: string; direction: 'up' | 'down' | 'flat' }) {
    const Icon = direction === 'up' ? ArrowUpRight : direction === 'down' ? ArrowDownRight : Minus;
    return (
        <span className={cn('inline-flex items-center gap-1 font-medium', direction === 'up' ? 'text-emerald-700' : direction === 'down' ? 'text-rose-700' : 'text-muted-foreground')}>
            <Icon className="h-3.5 w-3.5" />{text}<span className="font-normal text-muted-foreground">vs previous period</span>
        </span>
    );
}

function Donut({ slices, colors, center, centerLabel }: { slices: Slice[]; colors: Record<string, string>; center: string; centerLabel: string }) {
    const config = Object.fromEntries(slices.map(s => [s.key, { label: s.label, color: colors[s.key] || '#94a3b8' }])) as ChartConfig;
    return (
        <div className="flex flex-col items-center gap-3 sm:flex-row lg:flex-col xl:flex-row">
            <div className="relative h-[150px] w-[150px] shrink-0">
                <ChartContainer config={config} className="aspect-square h-[150px] w-[150px]">
                    <PieChart>
                        <ChartTooltip content={<ChartTooltipContent nameKey="key" hideLabel />} />
                        <Pie data={slices} dataKey="count" nameKey="key" innerRadius={48} outerRadius={70} strokeWidth={2} isAnimationActive={false}>
                            {slices.map(s => <Cell key={s.key} fill={colors[s.key] || '#94a3b8'} />)}
                        </Pie>
                    </PieChart>
                </ChartContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                    <span className="text-xl font-semibold tabular-nums">{center}</span>
                    <span className="text-[11px] text-muted-foreground">{centerLabel}</span>
                </div>
            </div>
            <ul className="w-full space-y-1.5 text-sm">
                {slices.map(s => (
                    <li key={s.key} className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: colors[s.key] || '#94a3b8' }} />{s.label}</span>
                        <span className="tabular-nums text-muted-foreground">{s.count}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function StackedBar({ slices, colors }: { slices: Slice[]; colors: Record<string, string> }) {
    const total = slices.reduce((n, s) => n + s.count, 0) || 1;
    return (
        <div className="space-y-3">
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={slices.map(s => `${s.label}: ${s.count}`).join(', ')}>
                {slices.map(s => <div key={s.key} style={{ width: `${(s.count / total) * 100}%`, background: colors[s.key] }} />)}
            </div>
            <ul className="space-y-1.5 text-sm">
                {slices.map(s => (
                    <li key={s.key} className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: colors[s.key] }} />{s.label}</span>
                        <span className="tabular-nums text-muted-foreground">{s.count} <span className="text-xs">({Math.round((s.count / total) * 100)}%)</span></span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function BarListCard({ title, description, slices, busy, empty, color }: {
    title: string;
    description: string;
    slices: Slice[];
    busy: boolean;
    empty: string;
    color: string;
}) {
    const [all, setAll] = useState(false);
    const max = Math.max(1, ...slices.map(s => s.count));
    const shown = all ? slices : slices.slice(0, 5);
    return (
        <Card>
            <CardHeader className="pb-2">
                <CardTitle className="text-base">{title}</CardTitle>
                <CardDescription>{description}</CardDescription>
            </CardHeader>
            <CardContent>
                {busy ? <ChartSkeleton short /> : slices.length === 0 ? <Empty text={empty} /> : (
                    <ul className="space-y-2.5">
                        {shown.map(s => (
                            <li key={s.key}>
                                <div className="flex items-baseline justify-between gap-2 text-sm">
                                    <span className="truncate" title={s.label}>{s.label}</span>
                                    <span className="tabular-nums text-muted-foreground">{s.count}</span>
                                </div>
                                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
                                    <div className={cn('h-full rounded-full', color)} style={{ width: `${(s.count / max) * 100}%` }} />
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
                {!busy && slices.length > 5 && (
                    <Button variant="link" className="mt-1 h-auto px-0 text-xs" onClick={() => setAll(a => !a)}>
                        {all ? 'Show top 5' : `Show all ${slices.length}`}
                    </Button>
                )}
            </CardContent>
        </Card>
    );
}

function Legend({ color, label }: { color: string; label: string }) {
    return <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: color }} />{label}</span>;
}

function ChartSkeleton({ short }: { short?: boolean }) {
    return <div className={cn('w-full animate-pulse rounded-md bg-muted', short ? 'h-[140px]' : 'h-[200px]')} />;
}

function Empty({ text }: { text: string }) {
    return <div className="flex h-[140px] items-center justify-center rounded-md border border-dashed text-center text-sm text-muted-foreground">{text}</div>;
}
