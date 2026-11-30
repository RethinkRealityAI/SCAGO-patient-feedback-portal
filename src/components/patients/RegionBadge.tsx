'use client';

import { MapPin, AlertCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import type { RegionSuggestion } from '@/lib/patients/region-suggest';
import { cn } from '@/lib/utils';

/** A person's region, or a gentle "waiting for an admin" state. */
export function RegionBadge({ region, needsReview, className }: { region?: string; needsReview?: boolean; className?: string }) {
    const unknown = !region || region === 'Unknown';
    if (unknown || needsReview) {
        return (
            <TooltipProvider>
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Badge variant="outline" className={cn('gap-1 border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200', className)}>
                            <AlertCircle className="h-3 w-3" />
                            {unknown ? 'Region pending' : region}
                        </Badge>
                    </TooltipTrigger>
                    <TooltipContent>An administrator will confirm this person&apos;s region.</TooltipContent>
                </Tooltip>
            </TooltipProvider>
        );
    }
    return (
        <Badge variant="outline" className={cn('gap-1', className)}>
            <MapPin className="h-3 w-3" />
            {region}
        </Badge>
    );
}

/** Plain-language result of automatic region matching, used on the add/intake screens. */
export function RegionOutcome({ suggestion, compact }: { suggestion?: RegionSuggestion | null; compact?: boolean }) {
    if (!suggestion) return <p className="text-sm text-muted-foreground">Region is set automatically from the city or postal code.</p>;
    if (suggestion.confidence === 'certain') {
        return (
            <div className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                    <p className="font-medium">Region: {suggestion.region}</p>
                    {!compact && <p className="text-emerald-800/80 dark:text-emerald-200/80">{suggestion.reason}</p>}
                </div>
            </div>
        );
    }
    return (
        <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
                <p className="font-medium">Region will be confirmed by an administrator</p>
                {!compact && (
                    <p className="text-amber-800/80 dark:text-amber-200/80">
                        {suggestion.confidence === 'likely'
                            ? `Likely ${suggestion.region} (${suggestion.reason.charAt(0).toLowerCase()}${suggestion.reason.slice(1)}). You can save now.`
                            : 'We could not match the location yet. You can save now.'}
                    </p>
                )}
            </div>
        </div>
    );
}
