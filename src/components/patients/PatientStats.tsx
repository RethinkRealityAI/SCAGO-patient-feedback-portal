'use client';

import { CalendarClock, FileWarning, PhoneOff, Users } from 'lucide-react';
import type { Patient } from '@/types/patient';
import { isServiceRecipient } from '@/lib/patients/relationships';
import { isFollowUpDue, matchesQuickView, type QuickView } from './PatientList';
import { cn } from '@/lib/utils';

/** Headline counts that double as one-click views of the directory. */
export function PatientStats({ patients, loading, active, onSelect }: {
    patients: Patient[];
    loading: boolean;
    active: QuickView;
    onSelect: (v: QuickView) => void;
}) {
    const supported = patients.filter(isServiceRecipient);
    const tiles: Array<{ key: QuickView; label: string; hint: string; value: number; icon: typeof Users; tone: string }> = [
        { key: 'all', label: 'Active people', hint: 'Everyone we currently support', value: supported.filter(p => p.caseStatus === 'active').length, icon: Users, tone: 'text-primary' },
        { key: 'follow_up_due', label: 'Follow-ups due', hint: 'Planned follow-up is today or earlier', value: supported.filter(p => isFollowUpDue(p)).length, icon: CalendarClock, tone: 'text-amber-600' },
        { key: 'not_contacted', label: 'No contact in 30 days', hint: 'Active, with no interaction logged recently', value: supported.filter(p => matchesQuickView(p, 'not_contacted')).length, icon: PhoneOff, tone: 'text-rose-600' },
        { key: 'missing_consent', label: 'Consent missing', hint: 'Send the consent form from their profile', value: supported.filter(p => matchesQuickView(p, 'missing_consent')).length, icon: FileWarning, tone: 'text-sky-600' },
    ];
    return (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {tiles.map(t => (
                <button
                    key={t.key}
                    type="button"
                    onClick={() => onSelect(active === t.key ? 'all' : t.key)}
                    aria-pressed={active === t.key}
                    title={t.hint}
                    className={cn(
                        'rounded-lg border bg-card p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        active === t.key && t.key !== 'all' && 'border-primary ring-1 ring-primary'
                    )}
                >
                    <div className="flex items-center justify-between">
                        <span className="text-sm text-muted-foreground">{t.label}</span>
                        <t.icon className={cn('h-4 w-4', t.tone)} />
                    </div>
                    <div className="mt-2 text-2xl font-semibold tabular-nums">{loading ? <span className="inline-block h-7 w-10 animate-pulse rounded bg-muted" /> : t.value}</div>
                </button>
            ))}
        </div>
    );
}
