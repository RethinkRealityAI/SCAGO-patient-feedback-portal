'use client';

import { Input } from '@/components/ui/input';
import { ontarioHospitals } from '@/lib/hospital-names';

const OPTIONS = ontarioHospitals.filter(h => h.value !== 'other').map(h => h.label);

/** Free-text hospital field that suggests known hospitals as you type. */
export function HospitalInput({ id, value, onChange, placeholder = 'Start typing a hospital…' }: {
    id?: string;
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
}) {
    const listId = `${id || 'hospital'}-options`;
    return (
        <>
            <Input id={id} list={listId} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} autoComplete="off" />
            <datalist id={listId}>
                {OPTIONS.map(label => <option key={label} value={label} />)}
            </datalist>
        </>
    );
}
