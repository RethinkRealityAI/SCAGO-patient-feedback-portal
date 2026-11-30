'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Link2, Loader2, Mail, Phone, Plus, Search, Unlink, UserRound, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/hooks/use-toast';
import { addLinkedPerson, getLinkedPeople, linkPatients, searchPatients, unlinkPatients } from '@/app/patients/actions';
import { RELATIONSHIP_CHOICES, RELATIONSHIP_LABELS, relationshipLabel } from '@/lib/patients/relationships';
import { normalizeName } from '@/lib/patients/name-utils';
import { ageFrom } from '@/lib/patients/dates';
import type { Patient, RelationshipType } from '@/types/patient';

/** Relationships where the new person is usually someone we support themselves. */
const LIKELY_PATIENT: RelationshipType[] = ['child', 'ward', 'sibling', 'grandchild', 'cared_for'];

/**
 * Parents, guardians, caregivers and family linked to this person. Each link
 * is stored on both records, so it shows on both profiles and in the directory.
 */
export function HouseholdPanel({ patient, onChanged }: { patient: Patient; onChanged: () => void }) {
    const { toast } = useToast();
    const [people, setPeople] = useState<Array<{ relationship: RelationshipType; patient: Patient }>>([]);
    const [loading, setLoading] = useState(true);
    const [open, setOpen] = useState(false);
    const [mode, setMode] = useState<'new' | 'existing'>('new');
    const [relationship, setRelationship] = useState<RelationshipType>('parent');
    const [name, setName] = useState('');
    const [email, setEmail] = useState('');
    const [phone, setPhone] = useState('');
    const [dob, setDob] = useState('');
    const [search, setSearch] = useState('');
    const [results, setResults] = useState<Patient[]>([]);
    const [picked, setPicked] = useState<Patient | null>(null);
    const [saving, setSaving] = useState(false);
    const [toUnlink, setToUnlink] = useState<Patient | null>(null);

    const load = async () => {
        setLoading(true);
        const res = await getLinkedPeople(patient.id as string);
        if (res.success) setPeople(res.data);
        setLoading(false);
    };

    useEffect(() => { load(); }, [patient.id]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (mode !== 'existing' || search.trim().length < 2) { setResults([]); return; }
        let cancelled = false;
        const t = setTimeout(async () => {
            const res = await searchPatients(search.trim());
            if (!cancelled && res.success && res.data) setResults(res.data.filter((p: Patient) => p.id !== patient.id).slice(0, 8));
        }, 300);
        return () => { cancelled = true; clearTimeout(t); };
    }, [search, mode, patient.id]);

    const reset = () => {
        setName(''); setEmail(''); setPhone(''); setDob(''); setSearch(''); setPicked(null); setRelationship('parent'); setMode('new');
    };

    const save = async () => {
        setSaving(true);
        const res = mode === 'new'
            ? await addLinkedPerson(patient.id as string, {
                fullName: normalizeName(name),
                relationship,
                email: email.trim() || undefined,
                phone: phone.trim() || undefined,
                dateOfBirth: dob || undefined,
                recordType: LIKELY_PATIENT.includes(relationship) ? 'patient' : 'caregiver',
            })
            : await linkPatients(patient.id as string, picked?.id as string, relationship);
        setSaving(false);
        if (!res.success) {
            toast({ title: 'Could not link', description: res.error, variant: 'destructive' });
            return;
        }
        toast({ title: 'Linked', description: `${mode === 'new' ? normalizeName(name) : picked?.fullName} now shows as ${patient.fullName}'s ${relationshipLabel(relationship).toLowerCase()}.` });
        setOpen(false);
        reset();
        load();
        onChanged();
    };

    const unlink = async () => {
        if (!toUnlink?.id) return;
        const res = await unlinkPatients(patient.id as string, toUnlink.id);
        setToUnlink(null);
        if (res.success) { load(); onChanged(); }
        else toast({ title: 'Could not unlink', description: res.error, variant: 'destructive' });
    };

    const canSave = mode === 'new' ? name.trim().length > 1 : Boolean(picked);

    return (
        <Card>
            <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
                <div>
                    <CardTitle className="text-lg">Family &amp; caregivers</CardTitle>
                    <CardDescription>Parents, guardians and family linked to {patient.fullName}. Links show on both profiles.</CardDescription>
                </div>
                <Button size="sm" onClick={() => setOpen(true)}><Plus className="mr-2 h-4 w-4" />Add or link</Button>
            </CardHeader>
            <CardContent>
                {loading ? (
                    <div className="flex h-24 items-center justify-center text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>
                ) : people.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 rounded-md border border-dashed py-10 text-center">
                        <Users className="h-6 w-6 text-muted-foreground" />
                        <p className="text-sm text-muted-foreground">No one linked yet. Add a parent or guardian so their details sit with this record.</p>
                    </div>
                ) : (
                    <ul className="divide-y rounded-md border">
                        {people.map(({ relationship: rel, patient: p }) => {
                            const age = ageFrom(p.dateOfBirth);
                            return (
                                <li key={p.id} className="flex flex-wrap items-center gap-3 p-3">
                                    <UserRound className="h-5 w-5 text-muted-foreground" />
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <Link href={`/patients/${p.id}`} className="font-medium hover:underline">{p.fullName}</Link>
                                            <Badge variant="outline">{relationshipLabel(rel)}</Badge>
                                            {p.recordType === 'caregiver' ? <Badge variant="secondary">Contact only</Badge> : <Badge variant="secondary">Receives support</Badge>}
                                        </div>
                                        <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-muted-foreground">
                                            {age !== null && <span>{age} yrs</span>}
                                            {p.contactInfo?.phone && <a href={`tel:${p.contactInfo.phone}`} className="flex items-center gap-1 hover:underline"><Phone className="h-3 w-3" />{p.contactInfo.phone}</a>}
                                            {p.contactInfo?.email && <a href={`mailto:${p.contactInfo.email}`} className="flex items-center gap-1 hover:underline"><Mail className="h-3 w-3" />{p.contactInfo.email}</a>}
                                        </div>
                                    </div>
                                    <Button variant="ghost" size="sm" onClick={() => setToUnlink(p)}><Unlink className="mr-1.5 h-4 w-4" />Unlink</Button>
                                </li>
                            );
                        })}
                    </ul>
                )}
                {patient.guardianContact?.name && !people.some(p => normalizeName(p.patient.fullName) === normalizeName(patient.guardianContact?.name || '')) && (
                    <p className="mt-3 text-xs text-muted-foreground">
                        Older guardian details on this record: {patient.guardianContact.name}{patient.guardianContact.relation ? ` (${patient.guardianContact.relation})` : ''}. Add them here to link them properly.
                    </p>
                )}
            </CardContent>

            <Dialog open={open} onOpenChange={o => { setOpen(o); if (!o) reset(); }}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Add or link a family member</DialogTitle>
                        <DialogDescription>Parents and guardians are kept as contacts. If they later receive support themselves, log interactions on their own profile.</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4">
                        <div className="space-y-1.5">
                            <Label>They are {patient.fullName}&apos;s</Label>
                            <Select value={relationship} onValueChange={v => setRelationship(v as RelationshipType)}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>{RELATIONSHIP_CHOICES.map(r => <SelectItem key={r} value={r}>{RELATIONSHIP_LABELS[r]}</SelectItem>)}</SelectContent>
                            </Select>
                        </div>
                        <Tabs value={mode} onValueChange={v => setMode(v as 'new' | 'existing')}>
                            <TabsList className="grid w-full grid-cols-2">
                                <TabsTrigger value="new"><Plus className="mr-1.5 h-4 w-4" />New person</TabsTrigger>
                                <TabsTrigger value="existing"><Link2 className="mr-1.5 h-4 w-4" />Already in directory</TabsTrigger>
                            </TabsList>
                            <TabsContent value="new" className="space-y-3 pt-2">
                                <div className="space-y-1.5">
                                    <Label htmlFor="hh-name">Full name</Label>
                                    <Input id="hh-name" value={name} onChange={e => setName(e.target.value)} />
                                </div>
                                <div className="grid gap-3 sm:grid-cols-2">
                                    <div className="space-y-1.5">
                                        <Label htmlFor="hh-phone">Phone</Label>
                                        <Input id="hh-phone" type="tel" value={phone} onChange={e => setPhone(e.target.value)} />
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label htmlFor="hh-email">Email</Label>
                                        <Input id="hh-email" type="email" value={email} onChange={e => setEmail(e.target.value)} />
                                    </div>
                                </div>
                                {LIKELY_PATIENT.includes(relationship) && (
                                    <div className="space-y-1.5">
                                        <Label htmlFor="hh-dob">Date of birth <span className="font-normal text-muted-foreground">(if known)</span></Label>
                                        <Input id="hh-dob" type="date" value={dob} onChange={e => setDob(e.target.value)} />
                                    </div>
                                )}
                                <p className="text-xs text-muted-foreground">
                                    {LIKELY_PATIENT.includes(relationship)
                                        ? 'They will get their own row in the directory.'
                                        : `They will be listed under ${patient.fullName}, not as a separate patient.`} Their region and hospital follow this record.
                                </p>
                            </TabsContent>
                            <TabsContent value="existing" className="space-y-2 pt-2">
                                <div className="relative">
                                    <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                                    <Input value={search} onChange={e => { setSearch(e.target.value); setPicked(null); }} placeholder="Search by name" className="pl-8" aria-label="Search the directory" />
                                </div>
                                <div className="max-h-52 space-y-1 overflow-y-auto">
                                    {results.map(r => (
                                        <button
                                            key={r.id} type="button" onClick={() => setPicked(r)}
                                            className={`w-full rounded-md border px-3 py-2 text-left text-sm hover:bg-muted/50 ${picked?.id === r.id ? 'border-primary bg-primary/5' : 'border-transparent'}`}
                                        >
                                            <span className="font-medium">{r.fullName}</span>
                                            <span className="ml-2 text-xs text-muted-foreground">{r.hospital}</span>
                                        </button>
                                    ))}
                                    {search.trim().length >= 2 && results.length === 0 && <p className="py-3 text-center text-sm text-muted-foreground">No matches.</p>}
                                </div>
                            </TabsContent>
                        </Tabs>
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                        <Button onClick={save} disabled={!canSave || saving}>
                            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{mode === 'new' ? 'Add and link' : 'Link'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <ConfirmDialog
                open={Boolean(toUnlink)}
                onOpenChange={o => !o && setToUnlink(null)}
                onConfirm={unlink}
                title={`Unlink ${toUnlink?.fullName || ''}?`}
                description="Both records stay in the directory; only the link between them is removed."
                confirmText="Unlink"
                cancelText="Cancel"
            />
        </Card>
    );
}
