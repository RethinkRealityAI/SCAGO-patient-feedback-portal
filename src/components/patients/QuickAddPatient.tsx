'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Loader2, UserPlus, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useToast } from '@/hooks/use-toast';
import { createPatient, findPossibleDuplicates, previewRegion } from '@/app/patients/actions';
import type { RegionSuggestion } from '@/lib/patients/region-suggest';
import type { DuplicateMatch } from '@/lib/patients/name-utils';
import { normalizeName } from '@/lib/patients/name-utils';
import { CONSENT_STATUSES, COMMUNICATION_METHODS, type Patient } from '@/types/patient';
import { RegionOutcome } from './RegionBadge';
import { HospitalInput } from './HospitalInput';

const CONSENT_LABELS: Record<string, string> = { on_file: 'On file', not_obtained: 'Not yet obtained', withdrawn: 'Withdrawn', expired: 'Expired' };
const COMM_LABELS: Record<string, string> = { email: 'Email', call: 'Phone call', text: 'Text message' };

function useDebounced<T>(value: T, ms = 400): T {
    const [v, setV] = useState(value);
    useEffect(() => {
        const t = setTimeout(() => setV(value), ms);
        return () => clearTimeout(t);
    }, [value, ms]);
    return v;
}

/**
 * The short "add someone new" form. Only a name is needed; everything else can
 * be collected later by sending the consent form from their profile.
 */
export function QuickAddPatient({ isSuperAdmin, regions }: { isSuperAdmin: boolean; regions: string[] }) {
    const router = useRouter();
    const { toast } = useToast();
    const [recordType, setRecordType] = useState<'patient' | 'caregiver'>('patient');
    const [fullName, setFullName] = useState('');
    const [email, setEmail] = useState('');
    const [phone, setPhone] = useState('');
    const [dob, setDob] = useState('');
    const [hospital, setHospital] = useState('');
    const [city, setCity] = useState('');
    const [postalCode, setPostalCode] = useState('');
    const [diagnosis, setDiagnosis] = useState('Sickle Cell Disease');
    const [consentStatus, setConsentStatus] = useState<string>('not_obtained');
    const [preferred, setPreferred] = useState<string>('email');
    const [notes, setNotes] = useState('');
    const [regionOverride, setRegionOverride] = useState('auto');
    const [suggestion, setSuggestion] = useState<RegionSuggestion | null>(null);
    const [duplicates, setDuplicates] = useState<Array<DuplicateMatch & { hospital: string }>>([]);
    const [saving, setSaving] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});

    const location = useDebounced(`${city}|${postalCode}|${hospital}`);
    useEffect(() => {
        const [c, p, h] = location.split('|');
        if (!c && !p && !h) { setSuggestion(null); return; }
        let cancelled = false;
        previewRegion({ city: c, postalCode: p, hospital: h }).then(r => { if (!cancelled && r.success) setSuggestion(r.suggestion || null); });
        return () => { cancelled = true; };
    }, [location]);

    const identity = useDebounced(`${fullName}|${dob}|${email}|${phone}`, 600);
    useEffect(() => {
        const [n, d, e, p] = identity.split('|');
        if (n.trim().length < 3) { setDuplicates([]); return; }
        let cancelled = false;
        findPossibleDuplicates({ fullName: n, dateOfBirth: d || undefined, email: e, phone: p }).then(r => { if (!cancelled && r.success) setDuplicates(r.data); });
        return () => { cancelled = true; };
    }, [identity]);

    const validate = () => {
        const next: Record<string, string> = {};
        if (!fullName.trim()) next.fullName = 'Enter a name';
        if (email && !/^\S+@\S+\.\S+$/.test(email)) next.email = 'Enter a valid email';
        if (dob && new Date(dob) > new Date()) next.dob = 'Date of birth is in the future';
        setErrors(next);
        return Object.keys(next).length === 0;
    };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!validate()) return;
        setSaving(true);
        const data = {
            recordType,
            fullName: normalizeName(fullName),
            dateOfBirth: dob ? new Date(`${dob}T12:00:00`) : undefined,
            hospital: hospital.trim() || 'To be confirmed',
            region: isSuperAdmin && regionOverride !== 'auto' ? regionOverride : 'Unknown',
            diagnosis: recordType === 'patient' ? (diagnosis.trim() || 'Sickle Cell Disease') : undefined,
            intakeCity: city.trim() || undefined,
            contactInfo: { email: email.trim(), phone: phone.trim(), address: '' },
            emergencyContacts: [],
            preferredCommunication: preferred,
            consentStatus,
            caseStatus: 'active',
            needs: [],
            alerts: [],
            notes: notes.trim() || undefined,
            postalCode: postalCode.trim() || undefined,
        } as unknown as Patient & { postalCode?: string };
        const res = await createPatient(data);
        setSaving(false);
        if (!res.success) {
            toast({ title: 'Could not save', description: res.error, variant: 'destructive' });
            return;
        }
        toast({
            title: `${normalizeName(fullName)} added`,
            description: consentStatus !== 'on_file' && email ? 'Next: send them the consent form from their Documents tab.' : undefined,
        });
        router.push(`/patients/${res.id}${consentStatus !== 'on_file' && email ? '?tab=documents' : ''}`);
    };

    return (
        <form onSubmit={submit} noValidate>
            <Card>
                <CardHeader>
                    <CardTitle className="text-lg">Add someone new</CardTitle>
                    <CardDescription>Only a name is required. Add an email and you can send them the consent form to fill in the rest.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                    <fieldset className="space-y-2">
                        <legend className="text-sm font-medium">This person is</legend>
                        <RadioGroup value={recordType} onValueChange={v => setRecordType(v as 'patient' | 'caregiver')} className="grid gap-2 sm:grid-cols-2">
                            <Label className="flex cursor-pointer items-start gap-3 rounded-md border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                                <RadioGroupItem value="patient" className="mt-0.5" />
                                <span><span className="block font-medium">Someone we support</span><span className="text-xs font-normal text-muted-foreground">A patient, or a caregiver receiving our services</span></span>
                            </Label>
                            <Label className="flex cursor-pointer items-start gap-3 rounded-md border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                                <RadioGroupItem value="caregiver" className="mt-0.5" />
                                <span><span className="block font-medium">A parent or caregiver contact</span><span className="text-xs font-normal text-muted-foreground">Link them to a patient from the patient&apos;s profile</span></span>
                            </Label>
                        </RadioGroup>
                    </fieldset>

                    <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-1.5 sm:col-span-2">
                            <Label htmlFor="qa-name">Full name</Label>
                            <Input id="qa-name" value={fullName} onChange={e => setFullName(e.target.value)} onBlur={() => fullName && setFullName(normalizeName(fullName))} aria-invalid={Boolean(errors.fullName)} autoFocus />
                            {errors.fullName && <p className="text-sm text-destructive">{errors.fullName}</p>}
                        </div>
                        <div className="space-y-1.5">
                            <Label htmlFor="qa-email">Email</Label>
                            <Input id="qa-email" type="email" value={email} onChange={e => setEmail(e.target.value)} aria-invalid={Boolean(errors.email)} />
                            {errors.email && <p className="text-sm text-destructive">{errors.email}</p>}
                        </div>
                        <div className="space-y-1.5">
                            <Label htmlFor="qa-phone">Phone</Label>
                            <Input id="qa-phone" type="tel" value={phone} onChange={e => setPhone(e.target.value)} />
                        </div>
                        {recordType === 'patient' && (
                            <div className="space-y-1.5">
                                <Label htmlFor="qa-dob">Date of birth <span className="font-normal text-muted-foreground">(if known)</span></Label>
                                <Input id="qa-dob" type="date" value={dob} max={new Date().toISOString().slice(0, 10)} onChange={e => setDob(e.target.value)} aria-invalid={Boolean(errors.dob)} />
                                {errors.dob && <p className="text-sm text-destructive">{errors.dob}</p>}
                            </div>
                        )}
                        <div className="space-y-1.5">
                            <Label htmlFor="qa-hospital">Hospital <span className="font-normal text-muted-foreground">(if known)</span></Label>
                            <HospitalInput id="qa-hospital" value={hospital} onChange={setHospital} />
                        </div>
                    </div>

                    {duplicates.length > 0 && (
                        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/40" role="status">
                            <p className="flex items-center gap-2 font-medium text-amber-900 dark:text-amber-100"><AlertTriangle className="h-4 w-4" />Already in the directory?</p>
                            <ul className="mt-2 space-y-1">
                                {duplicates.map(d => (
                                    <li key={d.id} className="flex flex-wrap items-center gap-x-2">
                                        <Link href={`/patients/${d.id}`} className="font-medium underline underline-offset-2">{d.fullName}</Link>
                                        <span className="text-xs text-muted-foreground">{[d.hospital, ...d.reasons].filter(Boolean).join(' · ')}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    <section className="space-y-3">
                        <h3 className="text-sm font-semibold">Location</h3>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <div className="space-y-1.5">
                                <Label htmlFor="qa-city">City</Label>
                                <Input id="qa-city" value={city} onChange={e => setCity(e.target.value)} placeholder="e.g. Brampton" />
                            </div>
                            <div className="space-y-1.5">
                                <Label htmlFor="qa-postal">Postal code</Label>
                                <Input id="qa-postal" value={postalCode} onChange={e => setPostalCode(e.target.value.toUpperCase())} placeholder="e.g. L6T 1A1" maxLength={7} />
                            </div>
                        </div>
                        {isSuperAdmin ? (
                            <div className="grid gap-3 sm:grid-cols-2 sm:items-start">
                                <RegionOutcome suggestion={suggestion} compact />
                                <Select value={regionOverride} onValueChange={setRegionOverride}>
                                    <SelectTrigger aria-label="Region"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="auto">Set automatically</SelectItem>
                                        {regions.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                                    </SelectContent>
                                </Select>
                            </div>
                        ) : (
                            <RegionOutcome suggestion={suggestion} />
                        )}
                    </section>

                    <section className="grid gap-4 sm:grid-cols-3">
                        {recordType === 'patient' && (
                            <div className="space-y-1.5">
                                <Label htmlFor="qa-diagnosis">Diagnosis</Label>
                                <Input id="qa-diagnosis" value={diagnosis} onChange={e => setDiagnosis(e.target.value)} />
                            </div>
                        )}
                        <div className="space-y-1.5">
                            <Label>Consent</Label>
                            <Select value={consentStatus} onValueChange={setConsentStatus}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>{CONSENT_STATUSES.map(s => <SelectItem key={s} value={s}>{CONSENT_LABELS[s]}</SelectItem>)}</SelectContent>
                            </Select>
                        </div>
                        <div className="space-y-1.5">
                            <Label>Prefers</Label>
                            <Select value={preferred} onValueChange={setPreferred}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>{COMMUNICATION_METHODS.map(s => <SelectItem key={s} value={s}>{COMM_LABELS[s]}</SelectItem>)}</SelectContent>
                            </Select>
                        </div>
                    </section>

                    <div className="space-y-1.5">
                        <Label htmlFor="qa-notes">Notes <span className="font-normal text-muted-foreground">(optional)</span></Label>
                        <Textarea id="qa-notes" value={notes} onChange={e => setNotes(e.target.value)} rows={3} placeholder="Only what the team needs to know. Avoid detailed health information." />
                    </div>

                    <div className="flex justify-end gap-2 border-t pt-4">
                        <Button type="button" variant="ghost" onClick={() => router.push('/patients')}>Cancel</Button>
                        <Button type="submit" disabled={saving}>
                            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <UserPlus className="mr-2 h-4 w-4" />}
                            Add to directory
                        </Button>
                    </div>
                </CardContent>
            </Card>
        </form>
    );
}
