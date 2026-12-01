import { z } from 'zod';
import { DEFAULT_CITY_TO_REGION } from '@/lib/city-to-region';
import { ontarioCities } from '@/lib/location-data';
import { DEFAULT_REGIONS } from '@/types/patient';
import { readDoc } from '../plan';
import { patientsPerRegion, suppress } from '../stats';
import { defineRead, defineWrite, ToolError, type McpContext } from '../types';

export const slugCity = (value: string) =>
  value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

async function currentRegions(ctx: McpContext): Promise<string[]> {
  const doc = (await readDoc(ctx.db, 'config/regions')) as any;
  const regions: string[] = Array.isArray(doc?.regions) && doc.regions.length ? doc.regions : [...DEFAULT_REGIONS];
  const unique = [...new Set(regions.filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim()))];
  if (!unique.includes('Unknown')) unique.push('Unknown');
  return unique;
}

/** The mapping the portal actually uses: the saved one, or the built-in defaults when none is saved. */
async function effectiveMappings(ctx: McpContext): Promise<{ doc: any; mappings: Record<string, string>; usingDefaults: boolean }> {
  const doc = (await readDoc(ctx.db, 'config/region_mappings')) as any;
  const valid = new Set(await currentRegions(ctx));
  const saved: Record<string, string> = {};
  for (const [city, region] of Object.entries((doc?.mappings || {}) as Record<string, string>)) {
    const c = slugCity(city);
    if (c && c !== 'other' && region !== 'Unknown' && valid.has(region)) saved[c] = region;
  }
  const usingDefaults = Object.keys(saved).length === 0;
  return { doc, mappings: usingDefaults ? { ...DEFAULT_CITY_TO_REGION } : saved, usingDefaults };
}

export const regionTools = [
  defineRead({
    name: 'regions_get',
    title: 'Get regions and city mapping',
    description: 'The region list, the city-to-region map used for routing and patient regions, and the region access policy (legacy or strict).',
    scope: 'read',
    input: {},
    run: async (ctx) => {
      const [regions, mapping, perms] = await Promise.all([currentRegions(ctx), effectiveMappings(ctx), readDoc(ctx.db, 'config/page_permissions')]);
      return {
        regions,
        accessPolicy: (perms as any)?.regionAccessPolicy?.mode === 'strict' ? 'strict' : 'legacy',
        cityToRegion: mapping.mappings,
        usingBuiltInDefaults: mapping.usingDefaults,
        citiesWithoutRegion: (ontarioCities as Array<{ value: string; label: string }>)
          .map((c) => slugCity(c.value || c.label))
          .filter((c) => c && c !== 'other' && !mapping.mappings[c]),
      };
    },
  }),

  defineWrite({
    name: 'regions_set',
    title: 'Set the region list',
    description: 'Replace the list of regions. "Unknown" is always kept. Removing a region that patients or city mappings use is refused unless force is true.',
    scope: 'regions:write',
    destructive: true,
    input: { regions: z.array(z.string().min(1).max(60)).min(1).max(50), force: z.boolean().default(false) },
    plan: async (ctx, { regions, force }) => {
      const before = (await readDoc(ctx.db, 'config/regions')) as any;
      const current = await currentRegions(ctx);
      const next = [...new Set(regions.map((r) => r.trim()).filter((r) => r && r !== 'Unknown'))];
      next.push('Unknown');
      const removed = current.filter((r) => !next.includes(r));
      const warnings: string[] = [];
      if (removed.length) {
        const perRegion = await patientsPerRegion(ctx.db);
        const { mappings } = await effectiveMappings(ctx);
        for (const r of removed) {
          const patients = perRegion[r] || 0;
          const cities = Object.values(mappings).filter((v) => v === r).length;
          if (patients || cities) {
            const msg = `Region "${r}" is used by ${suppress(patients)} patient record(s) and ${cities} city mapping(s).`;
            if (!force) throw new ToolError(`${msg} Move them first, or repeat with force: true.`);
            warnings.push(msg);
          }
        }
      }
      return {
        summary: `Set regions to: ${next.join(', ')}${removed.length ? ` (removing ${removed.join(', ')})` : ''}`,
        ops: [{ type: 'doc', path: 'config/regions', before, after: { ...(before || {}), regions: next }, stamp: true }],
        warnings,
      };
    },
  }),

  defineWrite({
    name: 'region_mappings_update',
    title: 'Change city-to-region mappings',
    description:
      'Set or remove the region for cities (slugs like "north-bay" or names like "North Bay"). Merges with the current map. When nothing is saved yet, the built-in defaults are saved along with your changes.',
    scope: 'regions:write',
    input: {
      set: z.record(z.string()).optional().describe('City -> region, e.g. {"niagara-falls": "Hamilton-Wentworth"}'),
      remove: z.array(z.string()).optional().describe('Cities to unmap (they become Unknown).'),
    },
    plan: async (ctx, args) => {
      if (!args.set && !args.remove?.length) throw new ToolError('Nothing to change.');
      const valid = await currentRegions(ctx);
      const { doc, mappings } = await effectiveMappings(ctx);
      const next = { ...mappings };
      for (const [city, region] of Object.entries(args.set || {})) {
        const c = slugCity(city);
        if (!c || c === 'other') throw new ToolError(`"${city}" is not a usable city.`);
        if (!valid.includes(region) || region === 'Unknown') throw new ToolError(`"${region}" is not a region. Regions: ${valid.filter((r) => r !== 'Unknown').join(', ')}.`);
        next[c] = region;
      }
      for (const city of args.remove || []) delete next[slugCity(city)];
      const cities = Array.isArray(doc?.cities) && doc.cities.length ? doc.cities : (ontarioCities as any[]).map((c) => ({ label: c.label, value: slugCity(c.value || c.label) })).filter((c) => c.value && c.value !== 'other');
      return {
        summary: `Update city mapping: ${Object.keys(args.set || {}).length} set, ${(args.remove || []).length} removed. Affects routing of new responses and suggested patient regions from now on.`,
        ops: [{ type: 'doc', path: 'config/region_mappings', before: doc, after: { ...(doc || {}), mappings: next, cities }, stamp: true }],
      };
    },
  }),

  defineWrite({
    name: 'region_access_policy_set',
    title: 'Set region access policy',
    description: '"strict": staff see only patients in their assigned regions. "legacy": the older, looser behaviour.',
    scope: 'regions:write',
    destructive: true,
    input: { mode: z.enum(['legacy', 'strict']) },
    plan: async (ctx, { mode }) => {
      const before = (await readDoc(ctx.db, 'config/page_permissions')) as any;
      return {
        summary: `Set region access policy to ${mode}`,
        ops: [{ type: 'doc', path: 'config/page_permissions', before, after: { ...(before || {}), regionAccessPolicy: { mode, updatedBy: ctx.actor } } }],
        warnings: mode === 'legacy' ? ['Legacy mode lets staff see patients outside their regions.'] : [],
      };
    },
  }),
];
