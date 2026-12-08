'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CalendarX, CheckCircle2, Loader2, MapPinned, Sparkles, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import {
    applyRegionAssignments, autoAssignCertainRegions, countPlaceholderBirthDates, getRegionReviewQueue, repairPlaceholderBirthDates,
    type RegionReviewItem,
} from '@/app/patients/actions';

interface Choice { region: string; remember: boolean; include: boolean }

const CONFIDENCE_LABEL = { certain: 'Certain', likely: 'Likely', none: 'No match' } as const;

export default function RegionReviewPage() {
    const { toast } = useToast();
    const [items, setItems] = useState<RegionReviewItem[]>([]);
    const [regions, setRegions] = useState<string[]>([]);
    const [choices, setChoices] = useState<Record<string, Choice>>({});
    const [loading, setLoading] = useState(true);
    const [denied, setDenied] = useState(false);
    const [busy, setBusy] = useState<'auto' | 'apply' | 'dob' | null>(null);
    const [placeholderDobs, setPlaceholderDobs] = useState(0);

    const load = async () => {
        setLoading(true);
        const [res, dobs] = await Promise.all([getRegionReviewQueue(), countPlaceholderBirthDates()]);
        if (!res.success) {
            setDenied(true);
        } else {
            setItems(res.data);
            setRegions(res.regions);
            setChoices(Object.fromEntries(res.data.map(i => [i.id, {
                region: i.suggestion.confidence !== 'none' ? i.suggestion.region : '',
                remember: Boolean(i.intakeCity) && i.suggestion.source !== 'intake_city',
                include: i.suggestion.confidence !== 'none',
            }])));
        }
        setPlaceholderDobs(dobs);
        setLoading(false);
    };

    useEffect(() => { load(); }, []);

    const certainCount = items.filter(i => i.suggestion.confidence === 'certain').length;
    const ready = useMemo(() => items.filter(i => choices[i.id]?.include && choices[i.id]?.region), [items, choices]);
    const set = (id: string, patch: Partial<Choice>) => setChoices(c => ({ ...c, [id]: { ...c[id], ...patch } }));
    const allIncluded = items.length > 0 && items.every(i => choices[i.id]?.include);
    const includeAll = (include: boolean) => setChoices(c => Object.fromEntries(items.map(i => [i.id, { ...c[i.id], include }])));
    // One region for everyone ticked, e.g. after importing one coordinator's tracker.
    // It never remembers cities: a bulk pick says nothing about where a city belongs.
    const setRegionForTicked = (region: string) => setChoices(c => Object.fromEntries(items.map(i => [i.id, c[i.id]?.include ? { ...c[i.id], region, remember: false } : c[i.id]])));

    const autoAssign = async () => {
        setBusy('auto');
        const res = await autoAssignCertainRegions();
        setBusy(null);
        if (res.success) toast({ title: `${res.updated} regions filled in`, description: `${res.remaining} still need a decision.` });
        else toast({ title: 'Could not auto-assign', description: res.error, variant: 'destructive' });
        load();
    };

    const apply = async () => {
        setBusy('apply');
        const res = await applyRegionAssignments(ready.map(i => ({ patientId: i.id, region: choices[i.id].region, rememberCity: choices[i.id].remember })));
        setBusy(null);
        if (res.success) {
            toast({
                title: `${res.updated} people assigned`,
                description: res.rememberedCities.length ? `Remembered ${res.rememberedCities.length} new ${res.rememberedCities.length === 1 ? 'city' : 'cities'} for next time.` : undefined,
            });
            load();
        } else toast({ title: 'Could not save', description: res.error, variant: 'destructive' });
    };

    const fixDobs = async () => {
        setBusy('dob');
        const res = await repairPlaceholderBirthDates();
        setBusy(null);
        if (res.success) toast({ title: 'Birthdays fixed', description: `${res.fixed} taken from consent forms, ${res.cleared} cleared to "not recorded".` });
        else toast({ title: 'Could not fix birthdays', description: res.error, variant: 'destructive' });
        load();
    };

    if (denied) {
        return (
            <div className="container mx-auto max-w-3xl py-16 text-center">
                <p className="font-medium">Only administrators can confirm regions.</p>
                <Button variant="link" asChild><Link href="/patients">Back to the directory</Link></Button>
            </div>
        );
    }

    return (
        <div className="container mx-auto max-w-6xl space-y-6 py-6">
            <div className="flex items-center gap-3">
                <Button variant="ghost" size="icon" asChild><Link href="/patients" aria-label="Back to directory"><ArrowLeft className="h-5 w-5" /></Link></Button>
                <div>
                    <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight"><MapPinned className="h-6 w-6" />Confirm regions</h1>
                    <p className="text-sm text-muted-foreground">People whose region could not be set automatically. Coordinators never pick regions; you confirm them here.</p>
                </div>
            </div>

            {placeholderDobs > 0 && (
                <Card className="border-amber-300">
                    <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                        <div className="flex items-start gap-3">
                            <CalendarX className="mt-0.5 h-5 w-5 text-amber-600" />
                            <div>
                                <p className="font-medium">{placeholderDobs} records show a January 1, 2000 birthday</p>
                                <p className="text-sm text-muted-foreground">The old intake screen filled in that date when the form had none. Fix takes the real date from each consent form, or clears it.</p>
                            </div>
                        </div>
                        <Button onClick={fixDobs} disabled={busy !== null}>{busy === 'dob' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Wand2 className="mr-2 h-4 w-4" />}Fix birthdays</Button>
                    </CardContent>
                </Card>
            )}

            <Card>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
                    <div>
                        <CardTitle className="text-lg">Waiting for a region <Badge variant="secondary" className="ml-1">{items.length}</Badge></CardTitle>
                        <CardDescription>Suggestions come from the city, postal code and hospital on file. Check each one, then save.</CardDescription>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {certainCount > 0 && (
                            <Button variant="outline" onClick={autoAssign} disabled={busy !== null}>
                                {busy === 'auto' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}Fill in {certainCount} certain
                            </Button>
                        )}
                        <Button onClick={apply} disabled={busy !== null || ready.length === 0}>
                            {busy === 'apply' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}Save {ready.length} selected
                        </Button>
                    </div>
                </CardHeader>
                <CardContent className="p-0">
                    {loading ? (
                        <div className="flex h-40 items-center justify-center text-muted-foreground"><Loader2 className="mr-2 h-5 w-5 animate-spin" />Loading…</div>
                    ) : items.length === 0 ? (
                        <div className="flex flex-col items-center gap-2 py-14 text-center">
                            <CheckCircle2 className="h-8 w-8 text-emerald-600" />
                            <p className="font-medium">Everyone has a region</p>
                        </div>
                    ) : (
                        <>
                        <div className="flex flex-wrap items-center gap-3 border-b bg-muted/40 px-4 py-3 text-sm">
                            <label className="flex items-center gap-2">
                                <Checkbox checked={allIncluded} onCheckedChange={v => includeAll(Boolean(v))} aria-label="Tick everyone" />
                                Tick everyone
                            </label>
                            <span className="text-muted-foreground">Set everyone ticked to</span>
                            <Select value="" onValueChange={setRegionForTicked}>
                                <SelectTrigger className="h-8 w-48" aria-label="Set region for everyone ticked"><SelectValue placeholder="Choose region" /></SelectTrigger>
                                <SelectContent>{regions.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
                            </Select>
                            <span className="text-muted-foreground">then check the list and save.</span>
                        </div>
                        <ul className="divide-y">
                            {items.map(i => {
                                const c = choices[i.id];
                                return (
                                    <li key={i.id} className="grid gap-3 p-4 md:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,1.4fr)_12rem] md:items-center">
                                        <Checkbox checked={c?.include} onCheckedChange={v => set(i.id, { include: Boolean(v) })} aria-label={`Include ${i.fullName}`} />
                                        <div className="min-w-0">
                                            <Link href={`/patients/${i.id}`} className="font-medium hover:underline">{i.fullName}</Link>
                                            {i.recordType === 'caregiver' && <Badge variant="secondary" className="ml-2 text-[10px]">Caregiver</Badge>}
                                            <p className="truncate text-xs text-muted-foreground">
                                                {[i.intakeCity && `City: ${i.intakeCity}`, i.postalPrefix && `Postal: ${i.postalPrefix}`, i.hospital && `Hospital: ${i.hospital}`].filter(Boolean).join(' · ') || 'No location on file'}
                                            </p>
                                        </div>
                                        <div className="text-sm">
                                            <Badge variant="outline" className={i.suggestion.confidence === 'certain' ? 'border-emerald-300 text-emerald-800 dark:text-emerald-200' : i.suggestion.confidence === 'likely' ? 'border-amber-300 text-amber-800 dark:text-amber-200' : ''}>
                                                {CONFIDENCE_LABEL[i.suggestion.confidence]}
                                            </Badge>
                                            <span className="ml-2 text-muted-foreground">{i.suggestion.reason}</span>
                                            {i.suggestion.conflicts?.length ? <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Clues disagree: also points to {i.suggestion.conflicts.join(', ')}</p> : null}
                                            {i.intakeCity && (
                                                <label className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                                                    <Checkbox checked={c?.remember} onCheckedChange={v => set(i.id, { remember: Boolean(v) })} />
                                                    Remember {i.intakeCity} for future forms
                                                </label>
                                            )}
                                        </div>
                                        <Select value={c?.region || ''} onValueChange={v => set(i.id, { region: v, include: true })}>
                                            <SelectTrigger aria-label={`Region for ${i.fullName}`}><SelectValue placeholder="Choose region" /></SelectTrigger>
                                            <SelectContent>{regions.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
                                        </Select>
                                    </li>
                                );
                            })}
                        </ul>
                        </>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}
