'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { format } from 'date-fns';
import { ClipboardList, Loader2, Search, UserCheck, Users, Mail, Phone, Building2, CalendarDays, Inbox } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { createFromConsent, getConsentCandidates, type ConsentCandidate, type ConsentPlanPerson } from '@/app/patients/actions';
import { RELATIONSHIP_LABELS } from '@/lib/patients/relationships';
import type { RelationshipType } from '@/types/patient';
import { RegionOutcome } from './RegionBadge';
import { HospitalInput } from './HospitalInput';
import { cn } from '@/lib/utils';

const CARER_RELATIONSHIPS: RelationshipType[] = ['parent', 'guardian', 'grandparent', 'caregiver', 'other_family'];

interface PlanRow extends ConsentPlanPerson {
    include: boolean;
    label: string;
}

/** Who to create from a consent form, using what the form tells us. */
function defaultPlan(c: ConsentCandidate): PlanRow[] {
    const others = c.individuals.filter(i => !i.isRespondent && i.fullName);
    const respondentIndividual = c.individuals.find(i => i.isRespondent);
    const respondentIsPatient = c.respondentHasScd || others.length === 0;
    const rows: PlanRow[] = [{
        source: 'respondent',
        label: 'Filled in the form',
        fullName: c.fullName,
        dateOfBirth: respondentIndividual?.dateOfBirth,
        recordType: respondentIsPatient ? 'patient' : 'caregiver',
        include: true,
    }];
    for (const ind of others) {
        rows.push({
            source: `individual${ind.index}`,
            label: `Named on the form (person ${ind.index})`,
            fullName: ind.fullName,
            dateOfBirth: ind.dateOfBirth,
            recordType: 'patient',
            include: true,
        });
    }
    return rows;
}

export function ConsentIntake() {
    const router = useRouter();
    const { toast } = useToast();
    const [candidates, setCandidates] = useState<ConsentCandidate[]>([]);
    const [loading, setLoading] = useState(true);
    const [query, setQuery] = useState('');
    const [selected, setSelected] = useState<ConsentCandidate | null>(null);
    const [plan, setPlan] = useState<PlanRow[]>([]);
    const [carerRelationship, setCarerRelationship] = useState<RelationshipType>('parent');
    const [hospital, setHospital] = useState('');
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        let cancelled = false;
        getConsentCandidates().then((res) => {
            if (cancelled) return;
            if (res.success && res.data) setCandidates(res.data);
            else toast({ title: 'Could not load consent forms', description: res.error, variant: 'destructive' });
        }).finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [toast]);

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return candidates;
        return candidates.filter(c => [c.fullName, c.email, c.city, c.primaryHospital, ...c.individuals.map(i => i.fullName)]
            .some(v => (v || '').toLowerCase().includes(q)));
    }, [candidates, query]);

    const select = (c: ConsentCandidate) => {
        setSelected(c);
        setPlan(defaultPlan(c));
        setCarerRelationship('parent');
        setHospital(c.primaryHospital || '');
    };

    const updateRow = (i: number, patch: Partial<PlanRow>) => setPlan(rows => rows.map((r, idx) => idx === i ? { ...r, ...patch } : r));

    const included = plan.filter(r => r.include && r.fullName.trim());
    const hasPatient = included.some(r => r.recordType === 'patient');
    const hasCarer = included.some(r => r.recordType === 'caregiver');
    const missingDob = included.filter(r => r.recordType === 'patient' && !r.dateOfBirth);

    const submit = async () => {
        if (!selected) return;
        setSaving(true);
        const res = await createFromConsent(
            { surveyId: selected.surveyId, submissionId: selected.submissionId, candidateKey: selected.candidateKey },
            {
                people: included.map(({ source, fullName, dateOfBirth, recordType }) => ({ source, fullName, dateOfBirth, recordType })),
                carerRelationship,
                details: { hospital: hospital.trim() || undefined },
            }
        );
        setSaving(false);
        if (!res.success) {
            toast({ title: 'Could not add', description: res.error, variant: 'destructive' });
            return;
        }
        setCandidates(prev => prev.filter(c => c.candidateKey !== selected.candidateKey));
        toast({
            title: res.ids.length > 1 ? `${res.ids.length} people added` : 'Patient added',
            description: res.regionNeedsReview ? 'An administrator will confirm their region.' : 'Their region was set from the consent form.',
        });
        router.push(`/patients/${res.primaryId}`);
    };

    if (loading) {
        return <div className="flex h-48 items-center justify-center text-muted-foreground"><Loader2 className="mr-2 h-5 w-5 animate-spin" />Loading consent forms…</div>;
    }

    if (candidates.length === 0) {
        return (
            <Card>
                <CardContent className="flex flex-col items-center gap-2 py-12 text-center">
                    <Inbox className="h-8 w-8 text-muted-foreground" />
                    <p className="font-medium">No consent forms waiting</p>
                    <p className="max-w-sm text-sm text-muted-foreground">Every consent form you can see has been added to the directory. Use &quot;Add manually&quot; for someone new.</p>
                </CardContent>
            </Card>
        );
    }

    return (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <Card className="flex max-h-[70vh] flex-col">
                <CardHeader className="space-y-3 pb-3">
                    <CardTitle className="flex items-center gap-2 text-base"><ClipboardList className="h-4 w-4" />Waiting to be added <Badge variant="secondary">{candidates.length}</Badge></CardTitle>
                    <div className="relative">
                        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                        <Input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search name, email, city…" className="pl-8" aria-label="Search consent forms" />
                    </div>
                </CardHeader>
                <CardContent className="flex-1 space-y-1 overflow-y-auto p-2 pt-0">
                    {filtered.map(c => (
                        <button
                            key={c.candidateKey}
                            type="button"
                            onClick={() => select(c)}
                            className={cn(
                                'w-full rounded-md border px-3 py-2 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                selected?.candidateKey === c.candidateKey ? 'border-primary bg-primary/5' : 'border-transparent'
                            )}
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="truncate font-medium">{c.fullName}</span>
                                <span className="shrink-0 text-xs text-muted-foreground">{format(new Date(c.submittedAt), 'MMM d, yyyy')}</span>
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                                {c.city && <span>{c.city}</span>}
                                {c.individuals.filter(i => !i.isRespondent).length > 0 && (
                                    <span className="flex items-center gap-1"><Users className="h-3 w-3" />+{c.individuals.filter(i => !i.isRespondent).length} named</span>
                                )}
                                {c.regionSuggestion.confidence !== 'certain' && <span className="text-amber-700 dark:text-amber-300">region pending</span>}
                            </div>
                        </button>
                    ))}
                    {filtered.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">No matches.</p>}
                </CardContent>
            </Card>

            {!selected ? (
                <Card className="flex items-center justify-center">
                    <CardContent className="py-12 text-center text-sm text-muted-foreground">Choose a consent form to review who will be added.</CardContent>
                </Card>
            ) : (
                <Card>
                    <CardHeader>
                        <CardTitle className="text-lg">{selected.fullName}</CardTitle>
                        <CardDescription className="flex flex-wrap gap-x-4 gap-y-1">
                            {selected.email && <span className="flex items-center gap-1"><Mail className="h-3.5 w-3.5" />{selected.email}</span>}
                            {selected.phone && <span className="flex items-center gap-1"><Phone className="h-3.5 w-3.5" />{selected.phone}</span>}
                            {selected.signatureDate && <span className="flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" />Signed {selected.signatureDate}</span>}
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-5">
                        <RegionOutcome suggestion={selected.regionSuggestion} />

                        <section className="space-y-2">
                            <h3 className="text-sm font-semibold">Who should be added?</h3>
                            <p className="text-xs text-muted-foreground">The patient is the person we support. A parent or guardian is kept as a linked contact under them.</p>
                            <div className="divide-y rounded-md border">
                                {plan.map((row, i) => (
                                    <div key={row.source} className="grid gap-2 p-3 sm:grid-cols-[auto_minmax(0,1fr)_9rem_10rem] sm:items-center">
                                        <Checkbox checked={row.include} onCheckedChange={v => updateRow(i, { include: Boolean(v) })} aria-label={`Include ${row.fullName}`} />
                                        <div className="min-w-0">
                                            <Input value={row.fullName} onChange={e => updateRow(i, { fullName: e.target.value })} aria-label="Full name" className="h-8" />
                                            <p className="mt-1 text-xs text-muted-foreground">{row.label}</p>
                                        </div>
                                        <Select value={row.recordType} onValueChange={v => updateRow(i, { recordType: v as PlanRow['recordType'] })}>
                                            <SelectTrigger className="h-8" aria-label="Role"><SelectValue /></SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="patient">Patient</SelectItem>
                                                <SelectItem value="caregiver">Parent / caregiver</SelectItem>
                                            </SelectContent>
                                        </Select>
                                        <Input
                                            type="date"
                                            value={row.dateOfBirth || ''}
                                            onChange={e => updateRow(i, { dateOfBirth: e.target.value || undefined })}
                                            aria-label="Date of birth"
                                            className="h-8"
                                            disabled={row.recordType === 'caregiver'}
                                        />
                                    </div>
                                ))}
                            </div>
                            {!hasPatient && <p className="text-sm text-destructive">Choose at least one patient.</p>}
                            {missingDob.length > 0 && (
                                <p className="text-xs text-muted-foreground">No date of birth on the form for {missingDob.map(r => r.fullName).join(', ')}. It will show as missing until someone adds it.</p>
                            )}
                        </section>

                        <div className="grid gap-4 sm:grid-cols-2">
                            {hasCarer && hasPatient && (
                                <div className="space-y-1.5">
                                    <Label>The caregiver is the patient&apos;s</Label>
                                    <Select value={carerRelationship} onValueChange={v => setCarerRelationship(v as RelationshipType)}>
                                        <SelectTrigger><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            {CARER_RELATIONSHIPS.map(r => <SelectItem key={r} value={r}>{RELATIONSHIP_LABELS[r]}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                            )}
                            <div className="space-y-1.5">
                                <Label htmlFor="intake-hospital" className="flex items-center gap-1"><Building2 className="h-3.5 w-3.5" />Hospital</Label>
                                <HospitalInput id="intake-hospital" value={hospital} onChange={setHospital} />
                            </div>
                        </div>

                        <div className="flex justify-end gap-2 border-t pt-4">
                            <Button variant="ghost" onClick={() => setSelected(null)}>Cancel</Button>
                            <Button onClick={submit} disabled={saving || !hasPatient}>
                                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <UserCheck className="mr-2 h-4 w-4" />}
                                Add {included.length > 1 ? `${included.length} people` : 'to directory'}
                            </Button>
                        </div>
                    </CardContent>
                </Card>
            )}
        </div>
    );
}
