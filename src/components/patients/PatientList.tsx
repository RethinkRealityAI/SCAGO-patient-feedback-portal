'use client';

import { Fragment, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { differenceInDays, format, startOfDay } from 'date-fns';
import {
    ChevronRight, Download, FileText, Loader2, MoreVertical, Plus, Search, SlidersHorizontal, User, UserRound, Users, X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Label } from '@/components/ui/label';
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/hooks/use-toast';
import { deletePatient, exportPatientsToCSV } from '@/app/patients/actions';
import { CASE_STATUSES, PATIENT_NEEDS, type Patient } from '@/types/patient';
import { buildDirectoryTree, filterTree, relationshipLabel, type DirectoryNode } from '@/lib/patients/relationships';
import { ageFrom } from '@/lib/patients/dates';
import { RegionBadge } from './RegionBadge';
import { cn } from '@/lib/utils';

export type QuickView = 'all' | 'follow_up_due' | 'not_contacted' | 'missing_consent' | 'new';

const PAGE = 50;

export function isFollowUpDue(p: Patient, today = startOfDay(new Date())): boolean {
    return Boolean(p.nextFollowUpDate) && new Date(p.nextFollowUpDate as Date) <= today && p.caseStatus === 'active';
}

export function isNotContacted(p: Patient): boolean {
    if (p.caseStatus !== 'active' || p.recordType === 'caregiver') return false;
    return !p.lastInteraction || differenceInDays(new Date(), new Date(p.lastInteraction.date)) > 30;
}

export function matchesQuickView(p: Patient, view: QuickView): boolean {
    switch (view) {
        case 'follow_up_due': return isFollowUpDue(p);
        case 'not_contacted': return isNotContacted(p);
        case 'missing_consent': return p.recordType !== 'caregiver' && p.consentStatus !== 'on_file';
        case 'new': return Boolean(p.createdAt) && differenceInDays(new Date(), new Date(p.createdAt as Date)) <= 7;
        default: return true;
    }
}

const STATUS_STYLES: Record<string, string> = {
    active: 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-200 dark:border-emerald-900',
    inactive: 'bg-muted text-muted-foreground',
    closed: 'bg-muted text-muted-foreground',
    deceased: 'bg-muted text-muted-foreground',
};

function PersonMeta({ p }: { p: Patient }) {
    const age = ageFrom(p.dateOfBirth);
    return (
        <span className="text-xs text-muted-foreground">
            {[age !== null ? `${age} yrs` : null, p.mrn ? `MRN ${p.mrn}` : null].filter(Boolean).join(' · ') || (p.recordType === 'caregiver' ? 'Caregiver contact' : 'Date of birth not recorded')}
        </span>
    );
}

interface PatientListProps {
    patients: Patient[];
    loading: boolean;
    quickView: QuickView;
    onQuickViewChange: (v: QuickView) => void;
    onChanged: () => void;
    regions: string[];
}

export function PatientList({ patients, loading, quickView, onQuickViewChange, onChanged, regions }: PatientListProps) {
    const router = useRouter();
    const { toast } = useToast();
    const [search, setSearch] = useState('');
    const [status, setStatus] = useState('active');
    const [region, setRegion] = useState('all');
    const [hospital, setHospital] = useState('all');
    const [need, setNeed] = useState('all');
    const [age, setAge] = useState('all');
    const [expanded, setExpanded] = useState<Set<string>>(new Set());
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [limit, setLimit] = useState(PAGE);
    const [toDelete, setToDelete] = useState<Patient | null>(null);
    const [exporting, setExporting] = useState(false);

    useEffect(() => { setLimit(PAGE); }, [search, status, region, hospital, need, age, quickView]);

    const hospitals = useMemo(() => Array.from(new Set(patients.map(p => p.hospital).filter(Boolean))).sort(), [patients]);
    const tree = useMemo(() => buildDirectoryTree(patients), [patients]);

    const rows = useMemo(() => {
        const q = search.trim().toLowerCase();
        const textMatch = (p: Patient) => !q || [p.fullName, p.hospital, p.mrn, p.contactInfo?.email, p.contactInfo?.phone, p.intakeCity]
            .some(v => (v || '').toLowerCase().includes(q));
        const searched = q ? filterTree(tree, textMatch) : tree;
        return searched.filter(({ patient: p }) => {
            if (status !== 'all' && p.caseStatus !== status) return false;
            if (region === 'pending' ? !(p.region === 'Unknown' || p.regionNeedsReview) : region !== 'all' && p.region !== region) return false;
            if (hospital !== 'all' && p.hospital !== hospital) return false;
            if (need !== 'all' && !(p.needs || []).includes(need)) return false;
            if (age !== 'all') {
                const a = ageFrom(p.dateOfBirth);
                if (a === null) return false;
                if (age === 'paediatric' && a >= 18) return false;
                if (age === 'adult' && a < 18) return false;
            }
            return matchesQuickView(p, quickView);
        });
    }, [tree, search, status, region, hospital, need, age, quickView]);

    const activeFilterCount = [region !== 'all', hospital !== 'all', need !== 'all', age !== 'all'].filter(Boolean).length;
    const visible = rows.slice(0, limit);
    const rowIds = rows.map(r => r.patient.id as string);
    const allSelected = rowIds.length > 0 && rowIds.every(id => selected.has(id));

    const clearFilters = () => {
        setSearch(''); setStatus('active'); setRegion('all'); setHospital('all'); setNeed('all'); setAge('all'); onQuickViewChange('all');
    };

    const toggle = (set: Set<string>, id: string) => {
        const next = new Set(set);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    };

    const exportCsv = async () => {
        const ids = selected.size ? [...selected] : rowIds;
        if (!ids.length) return;
        setExporting(true);
        const res = await exportPatientsToCSV(ids);
        setExporting(false);
        if (!res.success || !res.data) {
            toast({ title: 'Export failed', description: res.error, variant: 'destructive' });
            return;
        }
        const url = URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `scago-directory-${format(new Date(), 'yyyy-MM-dd')}.csv`;
        a.click();
        URL.revokeObjectURL(url);
        toast({ title: `Exported ${ids.length} records`, description: 'This file contains personal information. Store it securely and delete it when done.' });
    };

    const confirmDelete = async () => {
        if (!toDelete?.id) return;
        const res = await deletePatient(toDelete.id);
        setToDelete(null);
        if (res.success) {
            toast({ title: 'Record deleted' });
            onChanged();
        } else {
            toast({ title: 'Could not delete', description: res.error, variant: 'destructive' });
        }
    };

    const renderRow = (node: DirectoryNode) => {
        const p = node.patient;
        const id = p.id as string;
        const isOpen = expanded.has(id);
        const due = isFollowUpDue(p);
        const stale = isNotContacted(p);
        return (
            <Fragment key={id}>
                <div className="group grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-3 border-b px-3 py-3 hover:bg-muted/40 md:grid-cols-[auto_auto_minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1.2fr)_auto]">
                    <Checkbox checked={selected.has(id)} onCheckedChange={() => setSelected(s => toggle(s, id))} aria-label={`Select ${p.fullName}`} />
                    {node.linked.length > 0 ? (
                        <Button
                            variant="ghost" size="icon" className="h-7 w-7"
                            onClick={() => setExpanded(s => toggle(s, id))}
                            aria-expanded={isOpen} aria-label={`${isOpen ? 'Hide' : 'Show'} ${node.linked.length} linked ${node.linked.length === 1 ? 'person' : 'people'}`}
                        >
                            <ChevronRight className={cn('h-4 w-4 transition-transform', isOpen && 'rotate-90')} />
                        </Button>
                    ) : <span className="w-7" />}
                    <Link href={`/patients/${id}`} className="min-w-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate font-medium">{p.fullName}</span>
                            {p.recordType === 'caregiver' && <Badge variant="secondary" className="text-[10px]">Caregiver</Badge>}
                            {node.linked.length > 0 && (
                                <span className="flex items-center gap-1 text-xs text-muted-foreground"><Users className="h-3 w-3" />{node.linked.length}</span>
                            )}
                        </div>
                        <PersonMeta p={p} />
                    </Link>
                    <div className="hidden min-w-0 md:block">
                        <div className="truncate text-sm">{p.hospital}</div>
                        <RegionBadge region={p.region} needsReview={p.regionNeedsReview} className="mt-1" />
                    </div>
                    <div className="hidden min-w-0 text-sm md:block">
                        {due ? (
                            <span className="font-medium text-amber-700 dark:text-amber-300">Follow up {format(new Date(p.nextFollowUpDate as Date), 'MMM d')}</span>
                        ) : p.lastInteraction ? (
                            <span className={cn(stale && 'text-destructive')}>Last contact {format(new Date(p.lastInteraction.date), 'MMM d, yyyy')}</span>
                        ) : (
                            <span className="text-muted-foreground">No contact logged</span>
                        )}
                        <div className="mt-1 flex gap-1">
                            <Badge variant="outline" className={cn('text-[10px] capitalize', STATUS_STYLES[p.caseStatus])}>{p.caseStatus}</Badge>
                            {p.recordType !== 'caregiver' && p.consentStatus !== 'on_file' && (
                                <Badge variant="outline" className="border-amber-200 bg-amber-50 text-[10px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">No consent</Badge>
                            )}
                        </div>
                    </div>
                    <div className="flex items-center justify-end gap-1">
                        <Button variant="ghost" size="sm" className="hidden h-8 sm:inline-flex" onClick={() => router.push(`/patients/${id}?tab=interactions&log=1`)}>
                            <FileText className="mr-1.5 h-4 w-4" />Log
                        </Button>
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`More actions for ${p.fullName}`}><MoreVertical className="h-4 w-4" /></Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem onClick={() => router.push(`/patients/${id}`)}><User className="mr-2 h-4 w-4" />Open profile</DropdownMenuItem>
                                <DropdownMenuItem onClick={() => router.push(`/patients/${id}?tab=interactions&log=1`)}><FileText className="mr-2 h-4 w-4" />Log interaction</DropdownMenuItem>
                                <DropdownMenuItem onClick={() => router.push(`/patients/${id}?tab=household`)}><Users className="mr-2 h-4 w-4" />Link family member</DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setToDelete(p)}>Delete record</DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </div>
                {isOpen && node.linked.map(l => (
                    <Link
                        key={`${id}-${l.patient.id}`}
                        href={`/patients/${l.patient.id}`}
                        className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-b bg-muted/20 py-2 pl-[4.25rem] pr-3 text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                        <UserRound className="h-4 w-4 text-muted-foreground" />
                        <span className="min-w-0 truncate">
                            <span className="font-medium">{l.patient.fullName}</span>
                            <span className="text-muted-foreground"> · {relationshipLabel(l.type)}</span>
                        </span>
                        <span className="truncate text-xs text-muted-foreground">{l.patient.contactInfo?.phone || l.patient.contactInfo?.email || ''}</span>
                    </Link>
                ))}
            </Fragment>
        );
    };

    return (
        <Card>
            <CardContent className="p-0">
                <div className="flex flex-col gap-3 border-b p-4 lg:flex-row lg:items-center">
                    <div className="relative flex-1">
                        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, family member, hospital, MRN, email or phone" className="pl-9" aria-label="Search the directory" />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <Select value={status} onValueChange={setStatus}>
                            <SelectTrigger className="w-[130px]" aria-label="Case status"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">All statuses</SelectItem>
                                {CASE_STATUSES.map(s => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
                            </SelectContent>
                        </Select>
                        <Popover>
                            <PopoverTrigger asChild>
                                <Button variant="outline" className="gap-2">
                                    <SlidersHorizontal className="h-4 w-4" />Filters
                                    {activeFilterCount > 0 && <Badge className="h-5 px-1.5">{activeFilterCount}</Badge>}
                                </Button>
                            </PopoverTrigger>
                            <PopoverContent align="end" className="w-72 space-y-3">
                                <div className="space-y-1.5">
                                    <Label>Region</Label>
                                    <Select value={region} onValueChange={setRegion}>
                                        <SelectTrigger><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">All regions</SelectItem>
                                            <SelectItem value="pending">Region pending</SelectItem>
                                            {regions.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="space-y-1.5">
                                    <Label>Hospital</Label>
                                    <Select value={hospital} onValueChange={setHospital}>
                                        <SelectTrigger><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">All hospitals</SelectItem>
                                            {hospitals.map(h => <SelectItem key={h} value={h}>{h}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="space-y-1.5">
                                    <Label>Age</Label>
                                    <Select value={age} onValueChange={setAge}>
                                        <SelectTrigger><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">All ages</SelectItem>
                                            <SelectItem value="paediatric">Under 18</SelectItem>
                                            <SelectItem value="adult">18 and over</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="space-y-1.5">
                                    <Label>Need</Label>
                                    <Select value={need} onValueChange={setNeed}>
                                        <SelectTrigger><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">Any need</SelectItem>
                                            {PATIENT_NEEDS.map(n => <SelectItem key={n} value={n} className="capitalize">{n.replace(/_/g, ' ')}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <Button variant="ghost" size="sm" className="w-full" onClick={clearFilters}>Reset all filters</Button>
                            </PopoverContent>
                        </Popover>
                        <Button variant="outline" onClick={exportCsv} disabled={exporting || rows.length === 0}>
                            {exporting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
                            {selected.size ? `Export ${selected.size}` : 'Export'}
                        </Button>
                    </div>
                </div>

                {(quickView !== 'all' || activeFilterCount > 0 || search) && (
                    <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-4 py-2 text-sm">
                        <span className="text-muted-foreground">Showing {rows.length} of {tree.length}</span>
                        <Button variant="link" size="sm" className="h-auto p-0" onClick={clearFilters}><X className="mr-1 h-3 w-3" />Clear</Button>
                    </div>
                )}

                <div className="hidden grid-cols-[auto_auto_minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1.2fr)_auto] items-center gap-3 border-b px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted-foreground md:grid">
                    <Checkbox
                        checked={allSelected}
                        onCheckedChange={() => setSelected(allSelected ? new Set() : new Set(rowIds))}
                        aria-label="Select all shown"
                    />
                    <span className="w-7" />
                    <span>Person we support</span>
                    <span>Hospital · region</span>
                    <span>Contact</span>
                    <span className="w-24" />
                </div>

                {loading ? (
                    <div className="flex h-40 items-center justify-center text-muted-foreground"><Loader2 className="mr-2 h-5 w-5 animate-spin" />Loading directory…</div>
                ) : rows.length === 0 ? (
                    <div className="flex flex-col items-center gap-3 py-14 text-center">
                        <Users className="h-8 w-8 text-muted-foreground" />
                        <p className="font-medium">{patients.length === 0 ? 'No one in the directory yet' : 'No one matches these filters'}</p>
                        {patients.length === 0 ? (
                            <Button onClick={() => router.push('/patients/new')}><Plus className="mr-2 h-4 w-4" />Add the first person</Button>
                        ) : (
                            <Button variant="outline" onClick={clearFilters}>Clear filters</Button>
                        )}
                    </div>
                ) : (
                    <div>{visible.map(renderRow)}</div>
                )}

                {rows.length > limit && (
                    <div className="flex justify-center p-4">
                        <Button variant="outline" onClick={() => setLimit(l => l + PAGE)}>Show more ({rows.length - limit} left)</Button>
                    </div>
                )}
            </CardContent>

            <ConfirmDialog
                open={Boolean(toDelete)}
                onOpenChange={o => !o && setToDelete(null)}
                onConfirm={confirmDelete}
                title={`Delete ${toDelete?.fullName || 'record'}?`}
                description="This permanently removes the record with its interactions and documents, and unlinks any family members. It cannot be undone."
                confirmText="Delete permanently"
                cancelText="Cancel"
                variant="destructive"
            />
        </Card>
    );
}
