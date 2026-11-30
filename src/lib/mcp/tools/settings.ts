import { z } from 'zod';
import { PAGE_PERMISSIONS } from '@/lib/permissions';
import { routingContacts, type RegionRoutingConfig } from '@/lib/region-routing';
import { allowedEmailDomains, allowedWebhookHosts, isAllowedEmail } from '../config';
import { maskSecrets } from '../phi';
import { readDoc } from '../plan';
import { defineRead, defineWrite, ToolError, type McpContext } from '../types';

/** Config documents the MCP may edit as plain settings. Access and routing docs have their own tools. */
const SETTINGS_DOCS = ['navigation', 'profile_page'] as const;

const formId = z.string().min(1).max(200).regex(/^[^/]+$/);

function checkEmails(list: string[], what: string) {
  const bad = list.filter((e) => !isAllowedEmail(e));
  if (bad.length) {
    throw new ToolError(`${what} must be on an approved domain (${allowedEmailDomains().join(', ')}). Not allowed: ${bad.join(', ')}. Change these in the portal's form editor if they are right.`);
  }
}

function checkWebhookUrl(url: string) {
  let host = '';
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') throw new Error();
    host = u.hostname.toLowerCase();
  } catch {
    throw new ToolError('A webhook URL must be a valid https:// address.');
  }
  if (!allowedWebhookHosts().includes(host)) {
    throw new ToolError(`Webhooks send every response out of the portal, so only approved hosts are allowed (MCP_ALLOWED_WEBHOOK_HOSTS: ${allowedWebhookHosts().join(', ') || 'none'}). ${host} is not one of them.`);
  }
}

async function loadForm(ctx: McpContext, id: string) {
  const form = (await readDoc(ctx.db, `surveys/${id}`)) as Record<string, any> | null;
  if (!form) throw new ToolError(`No form with id "${id}".`);
  return form;
}

const emailList = z.array(z.string().email().transform((e) => e.trim().toLowerCase()));

export const settingsTools = [
  defineRead({
    name: 'settings_get',
    title: 'Get portal settings',
    description: 'Navigation and profile-page settings, the page-permission catalogue, and the global webhook (URL only, secret masked).',
    scope: 'read',
    input: {},
    run: async (ctx) => {
      const [navigation, profilePage, webhooks] = await Promise.all([
        readDoc(ctx.db, 'config/navigation'),
        readDoc(ctx.db, 'config/profile_page'),
        readDoc(ctx.db, 'config/webhooks'),
      ]);
      return {
        navigation,
        profile_page: profilePage,
        globalWebhook: maskSecrets(webhooks),
        pagePermissions: PAGE_PERMISSIONS.map((p) => ({ key: p.key, label: p.label, description: p.description })),
      };
    },
  }),

  defineWrite({
    name: 'settings_update',
    title: 'Change portal settings',
    description: 'Set keys on the navigation or profile_page settings (null removes a key). Use settings_get first to see the current shape.',
    scope: 'settings:write',
    input: { doc: z.enum(SETTINGS_DOCS), set: z.record(z.any()) },
    plan: async (ctx, args) => {
      const path = `config/${args.doc}`;
      const before = (await readDoc(ctx.db, path)) as Record<string, any> | null;
      const after: Record<string, any> = { ...(before || {}) };
      for (const [k, v] of Object.entries(args.set)) {
        if (v === null) delete after[k];
        else after[k] = v;
      }
      return { summary: `Update ${args.doc} settings: ${Object.keys(args.set).join(', ')}`, ops: [{ type: 'doc', path, before: before as any, after: after as any, stamp: true }] };
    },
  }),

  defineRead({
    name: 'form_routing_get',
    title: 'Where a form\'s responses go',
    description: 'A form\'s email notification settings, regional contacts and webhook (URL only).',
    scope: 'read',
    input: { id: formId },
    run: async (ctx, { id }) => {
      const form = await loadForm(ctx, id);
      return {
        id,
        title: form.title,
        emailNotifications: form.emailNotifications || { enabled: false },
        webhook: { enabled: !!form.webhookEnabled, url: form.webhookUrl || null, secret: form.webhookSecret ? '••••••' : null },
        approvedEmailDomains: allowedEmailDomains(),
      };
    },
  }),

  defineWrite({
    name: 'form_update_routing',
    title: 'Change where a form\'s responses go',
    description:
      'Change a form\'s notification recipients, subject, sender name, PDF attachment, region routing (routes: region -> emails; areaRoutes for named city groups) or turn its webhook off. New recipients must be on an approved domain; a webhook can only be pointed at an approved host.',
    scope: 'routing:write',
    destructive: true,
    input: {
      id: formId,
      enabled: z.boolean().optional(),
      recipients: emailList.optional(),
      subject: z.string().max(300).optional(),
      senderName: z.string().max(100).optional(),
      attachPdf: z.boolean().optional(),
      regionRouting: z
        .object({
          enabled: z.boolean(),
          sourceFieldId: z.string().optional(),
          routes: z.record(emailList).optional(),
          areaRoutes: z.array(z.object({ name: z.string(), cities: z.array(z.string()), emails: emailList })).optional(),
          alwaysNotifyMain: z.boolean().optional(),
        })
        .optional(),
      webhookEnabled: z.boolean().optional(),
      webhookUrl: z.string().url().optional(),
    },
    plan: async (ctx, args) => {
      const before = await loadForm(ctx, args.id);
      const after: Record<string, any> = JSON.parse(JSON.stringify(before));
      const notif: Record<string, any> = { ...(after.emailNotifications || {}) };
      const prevRecipients: string[] = (notif.recipients || []).map((e: string) => e.toLowerCase());
      if (args.recipients) {
        checkEmails(args.recipients.filter((e) => !prevRecipients.includes(e)), 'New recipients');
        notif.recipients = args.recipients;
      }
      for (const k of ['enabled', 'subject', 'senderName', 'attachPdf'] as const) if (args[k] !== undefined) notif[k] = args[k];
      if (args.regionRouting) {
        const prevContacts = routingContacts(notif.regionRouting as RegionRoutingConfig);
        const routing: RegionRoutingConfig = { ...(notif.regionRouting || {}), ...args.regionRouting };
        checkEmails(routingContacts(routing).filter((e) => !prevContacts.includes(e)), 'New regional contacts');
        routing.contacts = routingContacts(routing); // kept in step for the Firestore rules
        notif.regionRouting = routing;
      }
      after.emailNotifications = notif;
      if (args.webhookUrl !== undefined) {
        checkWebhookUrl(args.webhookUrl);
        after.webhookUrl = args.webhookUrl;
      }
      if (args.webhookEnabled !== undefined) {
        if (args.webhookEnabled && !after.webhookUrl) throw new ToolError('Set webhookUrl before turning the webhook on.');
        if (args.webhookEnabled && !before.webhookEnabled) checkWebhookUrl(after.webhookUrl);
        after.webhookEnabled = args.webhookEnabled;
      }
      const warnings: string[] = [];
      if (notif.regionRouting?.enabled) {
        warnings.push('Regional contacts lose direct access to this form\'s responses in the dashboard and see only their own region\'s, as the Firestore rules require.');
      }
      return { summary: `Change where responses to "${before.title}" (${args.id}) are sent`, ops: [{ type: 'doc', path: `surveys/${args.id}`, before: before as any, after: after as any }], warnings };
    },
  }),

  defineWrite({
    name: 'global_webhook_update',
    title: 'Change the global webhook',
    description: 'Turn the portal-wide webhook off, or point it at an approved host.',
    scope: 'routing:write',
    destructive: true,
    input: { enabled: z.boolean(), url: z.string().url().optional() },
    plan: async (ctx, args) => {
      const before = (await readDoc(ctx.db, 'config/webhooks')) as Record<string, any> | null;
      const after: Record<string, any> = { ...(before || {}), enabled: args.enabled };
      if (args.url) {
        checkWebhookUrl(args.url);
        after.url = args.url;
      }
      if (args.enabled && !after.url) throw new ToolError('Give a url to turn the webhook on.');
      if (args.enabled && !args.url) checkWebhookUrl(after.url);
      return { summary: `${args.enabled ? 'Turn on' : 'Turn off'} the global webhook`, ops: [{ type: 'doc', path: 'config/webhooks', before: before as any, after: after as any }] };
    },
  }),
];
