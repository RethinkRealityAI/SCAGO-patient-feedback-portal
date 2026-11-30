'use client';

import { useEffect, useState } from 'react';
import { getPatientWorkspaceContext, type PatientWorkspaceContext } from '@/app/patients/actions';

const EMPTY: PatientWorkspaceContext = { isSuperAdmin: false, regionScope: null, regions: [], regionReviewCount: 0 };
let cached: PatientWorkspaceContext | null = null;

/** The signed-in coordinator's role and regions, loaded once per page view. */
export function usePatientWorkspace() {
    const [ctx, setCtx] = useState<PatientWorkspaceContext>(cached || EMPTY);
    const [loading, setLoading] = useState(!cached);
    useEffect(() => {
        let cancelled = false;
        getPatientWorkspaceContext().then(res => {
            if (cancelled || !res.success) return;
            cached = res.data;
            setCtx(res.data);
        }).finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, []);
    return { ...ctx, loading };
}
