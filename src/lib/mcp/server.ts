/**
 * Builds the MCP server for one request (SERVER-ONLY). Stateless: each HTTP
 * request gets a fresh server holding only the tools its token may use.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { checkRateLimit } from '@/lib/rate-limiter';
import { summarizeInput, writeAudit } from './audit';
import { CONFIRM_TTL_MINUTES, RATE_LIMIT_PER_MINUTE, signingSecret } from './config';
import { applyPlan, checkConfirmCode, ConflictError, describeOps, makeConfirmCode, type Plan } from './plan';
import { stableStringify } from './serialize';
import { formTools } from './tools/forms';
import { insightTools, toolScopes } from './tools/insights';
import { regionTools } from './tools/regions';
import { settingsTools } from './tools/settings';
import { userTools } from './tools/users';
import { ToolError, type McpContext, type McpTool } from './types';
import { sendWelcomeEmail } from './welcome-email';

export const ALL_TOOLS: McpTool[] = [...insightTools, ...formTools, ...regionTools, ...userTools, ...settingsTools];
for (const t of ALL_TOOLS) toolScopes.set(t.name, t.scope);

const INSTRUCTIONS = `Admin tools for the SCAGO patient portal (forms, regions, staff accounts, settings).
Patient records and form responses never leave the portal: statistics tools return counts only, with 1-4 shown as "<5".
Write tools are two-step: call once to get a preview and a confirmation code, show the preview to the person, and only after they agree call again with the same inputs plus confirm=<code>.
Every call is audited; every change can be undone with change_revert.`;

const MAX_OUTPUT = 120_000;

function text(value: unknown, isError = false) {
  let s = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (s.length > MAX_OUTPUT) s = `${s.slice(0, MAX_OUTPUT)}\n… (truncated; narrow the request)`;
  return { content: [{ type: 'text' as const, text: s }], ...(isError ? { isError: true } : {}) };
}

function dropNoOps(plan: Plan): Plan {
  return { ...plan, ops: plan.ops.filter((op) => stableStringify(op.before) !== stableStringify(op.after)) };
}

export function createMcpServer(ctx: McpContext, meta: { ip?: string }) {
  const server = new McpServer({ name: 'scago-portal-admin', version: '1.0.0' }, { instructions: INSTRUCTIONS });
  const base = { tokenId: ctx.token.id, tokenName: ctx.token.name, createdBy: ctx.token.createdBy, ip: meta.ip };

  for (const tool of ALL_TOOLS) {
    if (!ctx.token.scopes.includes(tool.scope)) continue;
    const isWrite = tool.mode === 'write';
    const shape = isWrite
      ? { ...tool.input, confirm: z.string().optional().describe('Leave empty to get a preview. To apply, repeat the identical call with the confirmation code from the preview.') }
      : tool.input;

    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: isWrite ? `${tool.description}\nTwo-step: returns a preview first; nothing changes until called again with confirm.` : tool.description,
        inputSchema: shape,
        annotations: {
          title: tool.title,
          readOnlyHint: !isWrite,
          destructiveHint: isWrite ? !!(tool as any).destructive : false,
          idempotentHint: !isWrite,
          openWorldHint: false,
        },
      },
      async (rawArgs: Record<string, unknown>) => {
        const started = Date.now();
        const input = summarizeInput(rawArgs);
        const audit = (e: { mode: 'read' | 'preview' | 'apply' | 'denied' | 'error'; ok: boolean; message?: string; changeId?: string }) =>
          writeAudit({ ...base, at: new Date().toISOString(), tool: tool.name, input, durationMs: Date.now() - started, ...e });

        const limit = checkRateLimit(`mcp:${ctx.token.id}`, { maxRequests: RATE_LIMIT_PER_MINUTE, windowMs: 60_000 });
        if (!limit.allowed) {
          await audit({ mode: 'denied', ok: false, message: 'rate limited' });
          return text('Too many calls; wait a minute and try again.', true);
        }

        try {
          if (tool.mode === 'read') {
            const result = await tool.run(ctx, rawArgs as any);
            await audit({ mode: 'read', ok: true });
            return text(result);
          }

          const { confirm, ...args } = rawArgs as Record<string, unknown> & { confirm?: string };
          const plan = dropNoOps(await tool.plan(ctx, args as any));
          if (plan.ops.length === 0 && !plan.followUp) {
            await audit({ mode: 'preview', ok: true, message: 'no changes' });
            return text({ status: 'no_changes', message: 'Everything is already as requested; nothing to do.' });
          }

          const secret = signingSecret();
          const preview = (reason?: string) => {
            const { code, expiresAt } = makeConfirmCode(secret, ctx.token.id, tool.name, plan, CONFIRM_TTL_MINUTES);
            return {
              status: 'preview',
              ...(reason ? { note: reason } : {}),
              summary: plan.summary,
              changes: describeOps(plan.ops),
              warnings: plan.warnings?.length ? plan.warnings : undefined,
              cannotBeFullyUndone: plan.irreversible,
              alsoSends: plan.followUp?.welcomeEmail
                ? `An email to ${plan.followUp.welcomeEmail.email} with a one-time link to set their password.`
                : undefined,
              confirm: code,
              confirmExpiresAt: expiresAt,
              howToApply: `Show this preview to the person. If they agree, call ${tool.name} again with the same inputs plus "confirm": "${code}".`,
            };
          };

          if (!confirm) {
            await audit({ mode: 'preview', ok: true, message: plan.summary });
            return text(preview());
          }

          const check = checkConfirmCode(secret, ctx.token.id, tool.name, plan, confirm);
          if (!check.ok) {
            const why =
              check.reason === 'expired'
                ? 'The confirmation code expired. Nothing was changed. Here is a fresh preview.'
                : 'The confirmation code does not match this change (the inputs differ from the preview, or the data changed since). Nothing was changed. Here is a fresh preview.';
            await audit({ mode: 'preview', ok: false, message: `confirm ${check.reason}` });
            return text(preview(why));
          }

          const applied = plan.ops.length === 0 ? null : await applyPlan(
            { db: ctx.db, auth: ctx.auth, makeTimestamp: (d) => Timestamp.fromDate(d) },
            { tool: tool.name, tokenId: ctx.token.id, tokenName: ctx.token.name, actor: ctx.actor, revertOf: tool.name === 'change_revert' ? String(args.changeId) : undefined },
            plan,
          );
          let email: string | undefined;
          if (plan.followUp?.welcomeEmail) {
            const w = plan.followUp.welcomeEmail;
            const res = await sendWelcomeEmail(ctx.auth, { email: w.email, name: w.name, origin: ctx.origin, isReset: w.isReset });
            email = res.sent ? `Set-password email sent to ${w.email}.` : `The set-password email was NOT sent (${res.error}). The person can use "Forgot password" on the sign-in page.`;
          }
          await audit({ mode: 'apply', ok: true, message: [plan.summary, email].filter(Boolean).join(' | '), changeId: applied?.changeId });
          return text({
            status: 'applied',
            summary: plan.summary,
            changeId: applied?.changeId,
            undo: !applied ? undefined : applied.revertible ? `change_revert with changeId "${applied.changeId}"` : 'Not automatically reversible (too large to snapshot).',
            email,
            warnings: plan.warnings?.length ? plan.warnings : undefined,
          });
        } catch (err) {
          if (err instanceof ToolError || err instanceof ConflictError || err instanceof z.ZodError) {
            const message = err instanceof z.ZodError ? err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : err.message;
            await audit({ mode: 'error', ok: false, message });
            return text(err instanceof ConflictError ? `${message} Nothing was changed; call again without confirm for a fresh preview.` : message, true);
          }
          console.error(`[mcp] ${tool.name} failed`, err);
          await audit({ mode: 'error', ok: false, message: (err as Error)?.message?.slice(0, 500) });
          return text('The portal hit an unexpected error; it has been logged. Nothing may have changed. Check changes_list before retrying.', true);
        }
      },
    );
  }
  return server;
}
