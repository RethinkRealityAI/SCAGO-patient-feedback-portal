'use client';

import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { CheckCircle2, Clock, Copy, Loader2, Mail, Send, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { cancelFormRequest, getFormRequests, listSendableForms, sendFormRequest, type SendableForm } from '@/app/patients/actions';
import type { FormRequestRecord } from '@/lib/patients/form-requests';
import type { Patient } from '@/types/patient';

const KIND_LABEL: Record<SendableForm['kind'], string> = { consent: 'Consent forms', hospital: 'Hospital report forms', other: 'Other forms' };

/**
 * Send one of the platform's forms (consent, hospital report, ...) to this
 * person. Their response is linked back to this profile; a consent form also
 * fills in details that are blank here.
 */
export function SendFormPanel({ patient, openOnLoad }: { patient: Patient; openOnLoad?: boolean }) {
    const { toast } = useToast();
    const [forms, setForms] = useState<SendableForm[]>([]);
    const [requests, setRequests] = useState<FormRequestRecord[]>([]);
    const [loading, setLoading] = useState(true);
    const [open, setOpen] = useState(Boolean(openOnLoad));
    const [surveyId, setSurveyId] = useState('');
    const [send, setSend] = useState<'email' | 'link'>(patient.contactInfo?.email ? 'email' : 'link');
    const [to, setTo] = useState(patient.contactInfo?.email || '');
    const [note, setNote] = useState('');
    const [saving, setSaving] = useState(false);
    const [link, setLink] = useState<string | null>(null);

    const load = async () => {
        const [f, r] = await Promise.all([listSendableForms(), getFormRequests(patient.id as string)]);
        if (f.success) {
            setForms(f.data);
            setSurveyId(prev => prev || f.data.find(x => x.kind === 'consent')?.id || f.data[0]?.id || '');
        }
        if (r.success) setRequests(r.data);
        setLoading(false);
    };

    useEffect(() => { load(); }, [patient.id]); // eslint-disable-line react-hooks/exhaustive-deps

    const close = () => { setOpen(false); setLink(null); setNote(''); };

    const submit = async () => {
        setSaving(true);
        const res = await sendFormRequest(patient.id as string, { surveyId, send, to, note });
        setSaving(false);
        if (!res.success) {
            toast({ title: 'Could not send', description: res.error, variant: 'destructive' });
            return;
        }
        load();
        if (res.emailed) {
            toast({ title: 'Form sent', description: `Emailed to ${to}. You will see it here when they reply.` });
            close();
        } else {
            setLink(res.link);
            if (res.emailError) toast({ title: 'Email not sent', description: res.emailError, variant: 'destructive' });
        }
    };

    const copy = async (value: string) => {
        try {
            await navigator.clipboard.writeText(value);
            toast({ title: 'Link copied', description: 'Send it by text or email. It is personal to this person.' });
        } catch {
            toast({ title: 'Copy failed', description: 'Select the link and copy it manually.' });
        }
    };

    const cancel = async (id: string) => {
        const res = await cancelFormRequest(patient.id as string, id);
        if (res.success) load();
        else toast({ title: 'Could not cancel', description: res.error, variant: 'destructive' });
    };

    const grouped = (['consent', 'hospital', 'other'] as const).map(kind => ({ kind, items: forms.filter(f => f.kind === kind) })).filter(g => g.items.length);
    const selected = forms.find(f => f.id === surveyId);

    return (
        <Card>
            <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
                <div>
                    <CardTitle className="text-lg">Forms sent</CardTitle>
                    <CardDescription>Send a platform form to this person. Their response is linked to this profile.</CardDescription>
                </div>
                <Button size="sm" onClick={() => setOpen(true)} disabled={loading || forms.length === 0}><Send className="mr-2 h-4 w-4" />Send a form</Button>
            </CardHeader>
            <CardContent>
                {loading ? (
                    <div className="flex h-16 items-center justify-center text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>
                ) : requests.length === 0 ? (
                    <p className="rounded-md border border-dashed py-6 text-center text-sm text-muted-foreground">
                        Nothing sent yet. {patient.consentStatus !== 'on_file' && 'Sending the consent form is the quickest way to collect their details.'}
                    </p>
                ) : (
                    <ul className="divide-y rounded-md border">
                        {requests.map(r => {
                            const expired = r.status === 'sent' && r.expiresAt.getTime() < Date.now();
                            return (
                                <li key={r.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                                    {r.status === 'completed' ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : r.status === 'cancelled' || expired ? <XCircle className="h-4 w-4 text-muted-foreground" /> : <Clock className="h-4 w-4 text-amber-600" />}
                                    <div className="min-w-0 flex-1">
                                        <div className="font-medium">{r.surveyTitle}</div>
                                        <div className="text-xs text-muted-foreground">
                                            {r.channel === 'email' ? `Emailed to ${r.sentTo}` : 'Link shared'} on {format(r.createdAt, 'MMM d, yyyy')}
                                            {r.status === 'completed' && r.completedAt && ` · completed ${format(r.completedAt, 'MMM d, yyyy')}`}
                                            {r.appliedFields?.length ? ` · filled in ${r.appliedFields.join(', ')}` : ''}
                                        </div>
                                    </div>
                                    {r.status === 'completed' && <Badge className="bg-emerald-600 hover:bg-emerald-600">Completed</Badge>}
                                    {r.status === 'cancelled' && <Badge variant="outline">Cancelled</Badge>}
                                    {expired && <Badge variant="outline">Expired</Badge>}
                                    {r.status === 'sent' && !expired && (
                                        <>
                                            <Badge variant="outline" className="border-amber-300 text-amber-800 dark:text-amber-200">Waiting</Badge>
                                            <Button variant="ghost" size="sm" onClick={() => cancel(r.id)}>Cancel link</Button>
                                        </>
                                    )}
                                    {r.status === 'completed' && r.submissionId && (
                                        <Button variant="ghost" size="sm" asChild><a href={`/dashboard/${r.surveyId}`}>View responses</a></Button>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
            </CardContent>

            <Dialog open={open} onOpenChange={o => (o ? setOpen(true) : close())}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Send a form to {patient.fullName}</DialogTitle>
                        <DialogDescription>They get a personal link. When they submit, the response shows on this profile.</DialogDescription>
                    </DialogHeader>
                    {link ? (
                        <div className="space-y-3">
                            <Label htmlFor="sf-link">Personal link</Label>
                            <div className="flex gap-2">
                                <Input id="sf-link" readOnly value={link} onFocus={e => e.currentTarget.select()} />
                                <Button type="button" onClick={() => copy(link)}><Copy className="mr-2 h-4 w-4" />Copy</Button>
                            </div>
                            <p className="text-xs text-muted-foreground">Works for 45 days, for this person only. You can cancel it from this profile.</p>
                        </div>
                    ) : (
                        <div className="space-y-4">
                            <div className="space-y-1.5">
                                <Label>Form</Label>
                                <Select value={surveyId} onValueChange={setSurveyId}>
                                    <SelectTrigger><SelectValue placeholder="Choose a form" /></SelectTrigger>
                                    <SelectContent>
                                        {grouped.map(g => (
                                            <SelectGroup key={g.kind}>
                                                <SelectLabel>{KIND_LABEL[g.kind]}</SelectLabel>
                                                {g.items.map(f => <SelectItem key={f.id} value={f.id}>{f.title}</SelectItem>)}
                                            </SelectGroup>
                                        ))}
                                    </SelectContent>
                                </Select>
                                {selected?.kind === 'consent' && <p className="text-xs text-muted-foreground">Their answers fill in any blank details here (date of birth, address, phone) and mark consent as on file. Nothing you entered is overwritten.</p>}
                            </div>
                            <RadioGroup value={send} onValueChange={v => setSend(v as 'email' | 'link')} className="grid gap-2 sm:grid-cols-2">
                                <Label className="flex cursor-pointer items-center gap-2 rounded-md border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                                    <RadioGroupItem value="email" /><Mail className="h-4 w-4" />Email it for me
                                </Label>
                                <Label className="flex cursor-pointer items-center gap-2 rounded-md border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                                    <RadioGroupItem value="link" /><Copy className="h-4 w-4" />Give me a link
                                </Label>
                            </RadioGroup>
                            {send === 'email' && (
                                <>
                                    <div className="space-y-1.5">
                                        <Label htmlFor="sf-to">Send to</Label>
                                        <Input id="sf-to" type="email" value={to} onChange={e => setTo(e.target.value)} />
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label htmlFor="sf-note">Short note <span className="font-normal text-muted-foreground">(optional)</span></Label>
                                        <Textarea id="sf-note" value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={600} placeholder="e.g. Thanks for chatting today. This helps us support you." />
                                        <p className="text-xs text-muted-foreground">The email only includes their first name, the form name and your note. Replies come to you.</p>
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                    <DialogFooter>
                        {link ? (
                            <Button onClick={close}>Done</Button>
                        ) : (
                            <>
                                <Button variant="ghost" onClick={close}>Cancel</Button>
                                <Button onClick={submit} disabled={saving || !surveyId || (send === 'email' && !to.trim())}>
                                    {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{send === 'email' ? 'Send email' : 'Create link'}
                                </Button>
                            </>
                        )}
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </Card>
    );
}
