import { z } from 'zod';
import { loadCityToRegionMap } from '@/lib/region-mappings-server';
import { readAudit } from '../audit';
import { CHANGES_COLLECTION, invertOps, type Op } from '../plan';
import { SCOPE_INFO, type McpScope } from '../scopes';
import { patientStats, submissionStats, yepStats } from '../stats';
import { defineRead, defineWrite, ToolError } from '../types';

const months = z.number().int().min(1).max(36).default(12);

/** Scope needed to undo a change, by the tool that made it. Filled in by the registry. */
export const toolScopes = new Map<string, McpScope>();

export const insightTools = [
  defineRead({
    name: 'whoami',
    title: 'About this connection',
    description: 'The token in use, its permissions and expiry, and the rules this MCP follows.',
    scope: 'read',
    input: {},
    run: async (ctx) => ({
      token: ctx.token.name,
      createdBy: ctx.token.createdBy,
      expiresAt: ctx.token.expiresAt,
      permissions: ctx.token.scopes.map((s) => `${s}: ${SCOPE_INFO[s].description}`),
      rules: [
        'Patient records, form responses and YEP participant records are never returned; statistics are counts with small numbers shown as "<5".',
        'Every write tool first returns a preview and a confirmation code. Repeat the same call with confirm set to that code to apply it.',
        'Every change is logged and can be undone with change_revert.',
      ],
    }),
  }),

  defineRead({
    name: 'portal_overview',
    title: 'Portal overview',
    description: 'A quick map of the portal: forms, staff by role, regions, and headline counts.',
    scope: 'read',
    input: {},
    run: async (ctx) => {
      const [forms, users, regions] = await Promise.all([
        ctx.db.collection('surveys').select('title').get(),
        ctx.auth.listUsers(1000),
        ctx.db.doc('config/regions').get(),
      ]);
      const byRole: Record<string, number> = {};
      for (const u of users.users) {
        const r = (u.customClaims as any)?.role || 'participant';
        byRole[r] = (byRole[r] || 0) + 1;
      }
      return {
        forms: forms.docs.map((d) => ({ id: d.id, title: d.get('title') || 'Untitled form' })),
        accountsByRole: byRole,
        regions: regions.exists ? regions.get('regions') : '(defaults)',
        next: 'Use stats_patients / stats_submissions / stats_yep for aggregate numbers.',
      };
    },
  }),

  defineRead({
    name: 'stats_submissions',
    title: 'Form response statistics',
    description: 'Response counts per form, by month and by region. Counts only; no responses.',
    scope: 'read',
    input: { formId: z.string().optional(), months },
    run: async (ctx, args) => submissionStats(ctx.db, { formId: args.formId, months: args.months, cityToRegion: await loadCityToRegionMap() }),
  }),

  defineRead({
    name: 'stats_patients',
    title: 'Patient workspace statistics',
    description: 'Patients by region, case status, consent status and hospital, new patients by month, and interactions by month and type. Counts only.',
    scope: 'read',
    input: { months },
    run: async (ctx, args) => patientStats(ctx.db, { months: args.months }),
  }),

  defineRead({
    name: 'stats_yep',
    title: 'Youth Empowerment Program statistics',
    description: 'Participants by region and status, mentors, workshops and meetings. Counts only.',
    scope: 'read',
    input: {},
    run: async (ctx) => yepStats(ctx.db),
  }),

  defineRead({
    name: 'audit_log',
    title: 'MCP audit log',
    description: 'Recent MCP calls: when, which token, which tool, and the outcome.',
    scope: 'read',
    input: { limit: z.number().int().min(1).max(200).default(50), tool: z.string().optional() },
    run: async (_ctx, args) => readAudit(args.limit, args.tool),
  }),

  defineRead({
    name: 'changes_list',
    title: 'Recent MCP changes',
    description: 'Changes made through the MCP, newest first, with ids for change_revert.',
    scope: 'read',
    input: { limit: z.number().int().min(1).max(100).default(20) },
    run: async (ctx, args) => {
      const snap = await ctx.db.collection(CHANGES_COLLECTION).orderBy('at', 'desc').limit(args.limit).get();
      return snap.docs.map((d) => {
        const c = d.data();
        return { changeId: d.id, at: c.at, tool: c.tool, by: c.actor, summary: c.summary, targets: c.targets, revertible: c.revertible, revertedAt: c.revertedAt || null, revertOf: c.revertOf || null };
      });
    },
  }),

  defineWrite({
    name: 'change_revert',
    title: 'Undo an MCP change',
    description: 'Put things back as they were before an earlier MCP change. Refused if what it changed has been edited since. Needs the permission that made the change.',
    scope: 'read',
    destructive: true,
    input: { changeId: z.string().min(1) },
    plan: async (ctx, { changeId }) => {
      const snap = await ctx.db.collection(CHANGES_COLLECTION).doc(changeId).get();
      if (!snap.exists) throw new ToolError(`No change ${changeId}. See changes_list.`);
      const c = snap.data()!;
      if (c.revertedAt) throw new ToolError(`Change ${changeId} was already undone (by ${c.revertedBy}).`);
      if (!c.revertible || !c.ops) throw new ToolError('This change was too large to snapshot, so it cannot be undone automatically.');
      const needed = toolScopes.get(c.tool);
      if (needed && !ctx.token.scopes.includes(needed)) throw new ToolError(`Undoing a ${c.tool} change needs the "${needed}" permission.`);
      const ops = invertOps(JSON.parse(c.ops) as Op[]);
      return {
        summary: `Undo change ${changeId}: ${c.summary}`,
        ops,
        irreversible: ops.some((op) => op.type === 'auth-user' && op.before === null) ? 'Re-created logins get a new account id and must reset their password.' : undefined,
      };
    },
  }),
];
