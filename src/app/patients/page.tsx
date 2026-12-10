'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { BookOpen, FileBarChart, MapPinned, Plus, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PatientList, type QuickView } from '@/components/patients/PatientList';
import { PatientStats } from '@/components/patients/PatientStats';
import { PatientOverview } from '@/components/patients/PatientOverview';
import { PatientTutorialModal } from '@/components/patients/patient-tutorial-modal';
import { usePatientWorkspace } from '@/components/patients/use-workspace';
import { getAllPatients } from '@/app/patients/actions';
import { useToast } from '@/hooks/use-toast';
import { PATIENT_GUIDE_URL } from '@/lib/patients/guide';
import type { Patient } from '@/types/patient';

export default function PatientsPage() {
    const { toast } = useToast();
    const workspace = usePatientWorkspace();
    const [patients, setPatients] = useState<Patient[]>([]);
    const [loading, setLoading] = useState(true);
    const [quickView, setQuickView] = useState<QuickView>('all');

    const load = useCallback(async () => {
        setLoading(true);
        const res = await getAllPatients();
        if (res.success) setPatients(res.data);
        else toast({ title: 'Could not load the directory', description: res.error, variant: 'destructive' });
        setLoading(false);
    }, [toast]);

    useEffect(() => { load(); }, [load]);

    return (
        <div className="container mx-auto space-y-6 py-6">
            <PatientTutorialModal />

            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                <div>
                    <h1 className="text-2xl font-bold tracking-tight">Patient directory</h1>
                    <p className="text-sm text-muted-foreground">Everyone we support, with their parents, guardians and caregivers listed underneath.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {workspace.isSuperAdmin && (
                        <Button variant="outline" asChild>
                            <Link href="/patients/regions">
                                <MapPinned className="mr-2 h-4 w-4" />Regions
                                {workspace.regionReviewCount > 0 && <Badge variant="secondary" className="ml-2">{workspace.regionReviewCount}</Badge>}
                            </Link>
                        </Button>
                    )}
                    <Button variant="outline" asChild><Link href="/patients/reports"><FileBarChart className="mr-2 h-4 w-4" />Reports</Link></Button>
                    <Button variant="outline" asChild><Link href="/patients/import"><Upload className="mr-2 h-4 w-4" />Import</Link></Button>
                    {PATIENT_GUIDE_URL && (
                        <Button variant="ghost" asChild>
                            <a href={PATIENT_GUIDE_URL} target="_blank" rel="noopener noreferrer"><BookOpen className="mr-2 h-4 w-4" />Guide</a>
                        </Button>
                    )}
                    <Button asChild><Link href="/patients/new"><Plus className="mr-2 h-4 w-4" />Add person</Link></Button>
                </div>
            </div>

            <PatientOverview
                patients={patients}
                loading={loading}
                onShowMissingConsent={() => {
                    setQuickView('missing_consent');
                    document.getElementById('patient-directory')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
            />

            <div id="patient-directory" className="scroll-mt-20 space-y-4">
                <h2 className="text-lg font-semibold tracking-tight">Directory</h2>
                <PatientStats patients={patients} loading={loading} active={quickView} onSelect={setQuickView} />

                <PatientList
                    patients={patients}
                    loading={loading}
                    quickView={quickView}
                    onQuickViewChange={setQuickView}
                    onChanged={load}
                    regions={workspace.regions}
                />
            </div>
        </div>
    );
}
