import { z } from 'zod';
import { PAGE_PERMISSIONS } from '@/lib/permissions';
import { allowedEmailDomains, isAllowedEmail } from '../config';
import { readAuthState, readDoc, type AuthState, type Op } from '../plan';
import { defineRead, defineWrite, ToolError, type McpContext } from '../types';

const ROLES = ['super-admin', 'admin', 'mentor', 'participant'] as const;
const ADMIN_ROLES = ['super-admin', 'admin'];
const PAGE_KEYS = PAGE_PERMISSIONS.map((p) => p.key) as [string, ...string[]];
/** Pages that show patient or response data. */
const PHI_PAGES = ['forms-dashboard', 'patient-management', 'program-reports', 'yep-dashboard', 'yep-portal'];

const email = z.string().email().max(200).transform((e) => e.trim().toLowerCase());

function checkDomain(address: string, why: string) {
  if (!isAllowedEmail(address)) {
    throw new ToolError(
      `${address} is outside the approved domains (${allowedEmailDomains().join(', ')}), and ${why} would let it see patient data. Do this in the portal's User Management page instead, where you can see who the person is.`,
    );
  }
}

async function permissionsDoc(ctx: McpContext) {
  return ((await readDoc(ctx.db, 'config/page_permissions')) || {}) as Record<string, any>;
}

function accessFor(perms: Record<string, any>, address: string) {
  return {
    pages: perms.routesByEmail?.[address] || [],
    forms: perms.formsByEmail?.[address] || [],
    regions: perms.regionsByEmail?.[address] || [],
    defaultView: perms.defaultViewByEmail?.[address] || null,
  };
}

function withAccess(perms: Record<string, any>, address: string, access: { pages?: string[] | null; forms?: string[] | null; regions?: string[] | null; defaultView?: string | null }) {
  const next = JSON.parse(JSON.stringify(perms));
  const put = (key: string, value: unknown) => {
    next[key] = { ...(next[key] || {}) };
    if (value === null) delete next[key][address];
    else next[key][address] = value;
  };
  if (access.pages !== undefined) put('routesByEmail', access.pages);
  if (access.forms !== undefined) put('formsByEmail', access.forms);
  if (access.regions !== undefined) put('regionsByEmail', access.regions);
  if (access.defaultView !== undefined) put('defaultViewByEmail', access.defaultView);
  return next;
}

async function requireUser(ctx: McpContext, address: string) {
  const found = await readAuthState(ctx.auth, address);
  if (!found) throw new ToolError(`No portal account for ${address}.`);
  return found;
}

const accessInput = {
  pages: z.array(z.enum(PAGE_KEYS)).optional().describe(`Pages the person may open: ${PAGE_KEYS.join(', ')}`),
  forms: z.array(z.string()).optional().describe('Form ids whose responses an admin may see (super-admins see all).'),
  regions: z.array(z.string()).optional().describe('Regions whose patients the person may see.'),
  defaultView: z.string().startsWith('/').optional().describe('Page to land on after sign-in, e.g. /dashboard'),
};

export const userTools = [
  defineRead({
    name: 'users_list',
    title: 'List staff accounts',
    description: 'Every portal login with role, status, last sign-in and page/form/region access.',
    scope: 'read',
    input: { role: z.enum(ROLES).optional() },
    run: async (ctx, { role }) => {
      const [list, perms] = await Promise.all([ctx.auth.listUsers(1000), permissionsDoc(ctx)]);
      return list.users
        .map((u) => {
          const address = (u.email || '').toLowerCase();
          return {
            email: address,
            name: u.displayName || undefined,
            role: (u.customClaims as any)?.role || 'participant',
            disabled: u.disabled,
            lastSignIn: u.metadata.lastSignInTime || null,
            ...accessFor(perms, address),
          };
        })
        .filter((u) => !role || u.role === role)
        .sort((a, b) => a.email.localeCompare(b.email));
    },
  }),

  defineRead({
    name: 'user_get',
    title: 'Get a staff account',
    description: 'One account: role, status, sign-in dates and access.',
    scope: 'read',
    input: { email },
    run: async (ctx, args) => {
      const u = await ctx.auth.getUserByEmail(args.email).catch(() => null);
      if (!u) throw new ToolError(`No portal account for ${args.email}.`);
      return {
        email: args.email,
        name: u.displayName || undefined,
        role: (u.customClaims as any)?.role || 'participant',
        disabled: u.disabled,
        emailVerified: u.emailVerified,
        created: u.metadata.creationTime,
        lastSignIn: u.metadata.lastSignInTime || null,
        ...accessFor(await permissionsDoc(ctx), args.email),
      };
    },
  }),

  defineWrite({
    name: 'user_invite',
    title: 'Create a staff account',
    description:
      'Create a portal login. No password is set: the person uses "Forgot password" on the sign-in page to choose one. Admin roles are limited to approved email domains.',
    scope: 'users:write',
    destructive: true,
    input: {
      email,
      name: z.string().max(120).optional(),
      role: z.enum(ROLES),
      ...accessInput,
      sendWelcomeEmail: z.boolean().default(true).describe('Email the person a one-time link to set their password (sent by the portal; the link is never shown here).'),
    },
    plan: async (ctx, args) => {
      if (await readAuthState(ctx.auth, args.email)) throw new ToolError(`${args.email} already has an account; use user_set_role or user_set_access.`);
      if (ADMIN_ROLES.includes(args.role)) checkDomain(args.email, `an ${args.role} role`);
      if ((args.pages || []).some((p) => PHI_PAGES.includes(p))) checkDomain(args.email, 'those pages');
      const raw = await readDoc(ctx.db, 'config/page_permissions');
      const perms = (raw || {}) as Record<string, any>;
      const after: AuthState = { role: args.role, disabled: false, displayName: args.name || null };
      const ops: Op[] = [{ type: 'auth-user', email: args.email, before: null, after }];
      if (args.pages || args.forms || args.regions || args.defaultView) {
        ops.push({ type: 'doc', path: 'config/page_permissions', before: raw as any, after: withAccess(perms, args.email, args) as any });
      }
      return {
        summary: `Create ${args.role} account for ${args.email}`,
        ops,
        followUp: args.sendWelcomeEmail ? { welcomeEmail: { email: args.email, name: args.name } } : undefined,
        warnings: args.sendWelcomeEmail ? [] : ['No email will be sent: the person must use "Forgot password" on the sign-in page to set a password.'],
      };
    },
  }),

  defineWrite({
    name: 'user_send_password_link',
    title: 'Email a set-password link',
    description: 'Email an existing account a one-time link to set or reset its password (e.g. the welcome email was missed). Changes nothing else.',
    scope: 'users:write',
    input: { email },
    plan: async (ctx, args) => {
      const found = await requireUser(ctx, args.email);
      if (found.state.disabled) throw new ToolError(`${args.email} is disabled; re-enable it first.`);
      return {
        summary: `Email ${args.email} a link to set their password`,
        ops: [],
        followUp: { welcomeEmail: { email: args.email, name: found.state.displayName, isReset: true } },
      };
    },
  }),

  defineWrite({
    name: 'user_set_role',
    title: 'Change a role',
    description: 'Change an account\'s role. Takes effect on the person\'s next page load. Admin roles are limited to approved email domains.',
    scope: 'users:write',
    destructive: true,
    input: { email, role: z.enum(ROLES) },
    plan: async (ctx, args) => {
      const found = await requireUser(ctx, args.email);
      if (ADMIN_ROLES.includes(args.role)) checkDomain(args.email, `an ${args.role} role`);
      if (found.uid === ctx.token.createdByUid && args.role !== 'super-admin') {
        throw new ToolError('This would remove super-admin from the person who created this MCP token, which also switches the token off. Do it in the portal instead.');
      }
      return {
        summary: `Change ${args.email} from ${found.state.role} to ${args.role}`,
        ops: [{ type: 'auth-user', email: args.email, uid: found.uid, before: found.state, after: { ...found.state, role: args.role } }],
      };
    },
  }),

  defineWrite({
    name: 'user_set_access',
    title: 'Change page, form or region access',
    description: 'Replace an account\'s pages, forms, regions or landing page. Only the lists you pass change.',
    scope: 'users:write',
    destructive: true,
    input: { email, ...accessInput },
    plan: async (ctx, args) => {
      const found = await requireUser(ctx, args.email);
      const raw = await readDoc(ctx.db, 'config/page_permissions');
      const perms = (raw || {}) as Record<string, any>;
      const current = accessFor(perms, args.email);
      const gaining = (args.pages || []).filter((p) => !current.pages.includes(p));
      if (gaining.some((p) => PHI_PAGES.includes(p)) || (args.forms || []).some((f) => !current.forms.includes(f)) || (args.regions || []).some((r) => !current.regions.includes(r))) {
        checkDomain(args.email, 'more access');
      }
      return {
        summary: `Change access for ${args.email} (${found.state.role})`,
        ops: [{ type: 'doc', path: 'config/page_permissions', before: raw as any, after: withAccess(perms, args.email, args) as any }],
      };
    },
  }),

  defineWrite({
    name: 'user_set_disabled',
    title: 'Disable or re-enable an account',
    description: 'Disabling signs the person out everywhere and blocks sign-in until re-enabled.',
    scope: 'users:write',
    destructive: true,
    input: { email, disabled: z.boolean() },
    plan: async (ctx, args) => {
      const found = await requireUser(ctx, args.email);
      if (found.uid === ctx.token.createdByUid) throw new ToolError('Refused: this is the account behind this MCP token.');
      return {
        summary: `${args.disabled ? 'Disable' : 'Re-enable'} ${args.email}`,
        ops: [{ type: 'auth-user', email: args.email, uid: found.uid, before: found.state, after: { ...found.state, disabled: args.disabled } }],
      };
    },
  }),

  defineWrite({
    name: 'user_delete',
    title: 'Delete an account',
    description: 'Delete a login and its access settings. Prefer user_set_disabled: an undo re-creates the login with a new id and no password.',
    scope: 'users:write',
    destructive: true,
    input: { email },
    plan: async (ctx, args) => {
      const found = await requireUser(ctx, args.email);
      if (found.uid === ctx.token.createdByUid) throw new ToolError('Refused: this is the account behind this MCP token.');
      const raw = await readDoc(ctx.db, 'config/page_permissions');
      const perms = (raw || {}) as Record<string, any>;
      return {
        summary: `Delete the account ${args.email} (${found.state.role})`,
        ops: [
          { type: 'doc', path: 'config/page_permissions', before: raw as any, after: withAccess(perms, args.email, { pages: null, forms: null, regions: null, defaultView: null }) as any },
          { type: 'auth-user', email: args.email, uid: found.uid, before: found.state, after: null },
        ],
        irreversible: 'Undo re-creates the login with the same email and role, but a new account id; the person must reset their password.',
      };
    },
  }),
];
