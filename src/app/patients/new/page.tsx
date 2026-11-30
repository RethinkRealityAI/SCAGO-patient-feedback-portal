'use client';

import { useRouter } from 'next/navigation';
import { ArrowLeft, ClipboardList, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ConsentIntake } from '@/components/patients/ConsentIntake';
import { QuickAddPatient } from '@/components/patients/QuickAddPatient';
import { usePatientWorkspace } from '@/components/patients/use-workspace';

export default function NewPatientPage() {
    const router = useRouter();
    const workspace = usePatientWorkspace();

    return (
        <div className="container mx-auto max-w-6xl space-y-6 py-6">
            <div className="flex items-center gap-3">
                <Button variant="ghost" size="icon" onClick={() => router.push('/patients')} aria-label="Back to directory">
                    <ArrowLeft className="h-5 w-5" />
                </Button>
                <div>
                    <h1 className="text-2xl font-bold tracking-tight">Add to the directory</h1>
                    <p className="text-sm text-muted-foreground">Start from a consent form someone already filled in, or add a person by hand.</p>
                </div>
            </div>

            <Tabs defaultValue="consent">
                <TabsList>
                    <TabsTrigger value="consent" className="gap-2"><ClipboardList className="h-4 w-4" />From a consent form</TabsTrigger>
                    <TabsTrigger value="manual" className="gap-2"><UserPlus className="h-4 w-4" />Add manually</TabsTrigger>
                </TabsList>
                <TabsContent value="consent" className="mt-4">
                    <ConsentIntake />
                </TabsContent>
                <TabsContent value="manual" className="mt-4 max-w-3xl">
                    <QuickAddPatient isSuperAdmin={workspace.isSuperAdmin} regions={workspace.regions} />
                </TabsContent>
            </Tabs>
        </div>
    );
}
