import { createHash } from 'crypto';
import { z } from 'zod';
import { maskSecrets } from '../phi';
import { readDoc } from '../plan';
import { editForm, outlineForm, validateForm, allFieldIds, type FormOperation } from '../forms-edit';
import { defineRead, defineWrite, ToolError, type McpContext } from '../types';
import { stableStringify } from '../serialize';
import { responseCount } from '../stats';

const formId = z.string().min(1).max(200).regex(/^[^/]+$/, 'A form id has no slashes.');

async function loadForm(ctx: McpContext, id: string): Promise<Record<string, any>> {
  const form = await readDoc(ctx.db, `surveys/${id}`);
  if (!form) throw new ToolError(`No form with id "${id}". Use forms_list to see the ids.`);
  return form as Record<string, any>;
}

function countQuestions(form: Record<string, any>): number {
  return allFieldIds(form.sections || []).length;
}

const fieldShape = z
  .record(z.any())
  .describe('A question, e.g. {"id":"favouriteColour","type":"radio","label":"…","options":[{"id":"o1","label":"Red","value":"red"}],"validation":{"required":true}}');

const operation = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add_section'), section: z.record(z.any()).describe('{"id","title","description?","fields?"}'), index: z.number().int().optional() }),
  z.object({ op: z.literal('update_section'), sectionId: z.string(), changes: z.record(z.any()).describe('Keys to set; null removes a key.') }),
  z.object({ op: z.literal('remove_section'), sectionId: z.string() }),
  z.object({ op: z.literal('move_section'), sectionId: z.string(), index: z.number().int() }),
  z.object({ op: z.literal('add_field'), sectionId: z.string(), field: fieldShape, index: z.number().int().optional(), groupId: z.string().optional() }),
  z.object({ op: z.literal('update_field'), fieldId: z.string(), changes: z.record(z.any()).describe('Keys to set on the question; null removes a key. The id cannot change.') }),
  z.object({ op: z.literal('remove_field'), fieldId: z.string() }),
  z.object({ op: z.literal('move_field'), fieldId: z.string(), sectionId: z.string(), index: z.number().int().optional(), groupId: z.string().optional() }),
]);

export const formTools = [
  defineRead({
    name: 'forms_list',
    title: 'List forms',
    description: 'Every form in the portal with its id, title, size and how responses are routed. No responses are included.',
    scope: 'read',
    input: {},
    run: async (ctx) => {
      const snap = await ctx.db.collection('surveys').get();
      return snap.docs
        .map((d) => {
          const f = d.data();
          return {
            id: d.id,
            title: f.title || 'Untitled form',
            slug: f.slug || undefined,
            sections: Array.isArray(f.sections) ? f.sections.length : 0,
            questions: countQuestions(f),
            emailNotifications: f.emailNotifications?.enabled ? `${(f.emailNotifications.recipients || []).length} recipient(s)` : 'off',
            regionRouting: f.emailNotifications?.regionRouting?.enabled ? 'on' : 'off',
            webhook: f.webhookEnabled ? 'on' : 'off',
          };
        })
        .sort((a, b) => a.title.localeCompare(b.title));
    },
  }),

  defineRead({
    name: 'form_get',
    title: 'Get a form',
    description:
      'A form definition. format "outline" (default) gives sections and questions; "full" gives every setting (appearance, thank-you page, conditions, French text). Webhook secrets are masked. Never includes responses.',
    scope: 'read',
    input: { id: formId, format: z.enum(['outline', 'full']).default('outline') },
    run: async (ctx, { id, format }) => {
      const form = await loadForm(ctx, id);
      return format === 'full' ? { id, ...maskSecrets(form) } : { id, ...outlineForm(form) };
    },
  }),

  defineRead({
    name: 'form_validate',
    title: 'Check a form for problems',
    description: 'Checks a form for duplicate or missing ids, unknown question types, empty choice lists and broken show-when conditions.',
    scope: 'read',
    input: { id: formId },
    run: async (ctx, { id }) => {
      const problems = validateForm(await loadForm(ctx, id));
      return problems.length ? { ok: false, problems } : { ok: true, problems: [] };
    },
  }),

  defineWrite({
    name: 'form_create',
    title: 'Create a form',
    description:
      'Create a new form, either blank, as a copy of an existing form (copyFrom), or from a full definition. A copy keeps the questions but never the original\'s email recipients or webhook: set those with form_update_routing.',
    scope: 'forms:write',
    input: {
      title: z.string().min(1).max(200),
      description: z.string().max(5000).optional(),
      copyFrom: formId.optional().describe('Id of a form to copy.'),
      definition: z.record(z.any()).optional().describe('Full form definition (sections, appearance, …) instead of a blank form.'),
    },
    plan: async (ctx, args) => {
      let base: Record<string, any>;
      if (args.copyFrom) base = await loadForm(ctx, args.copyFrom);
      else if (args.definition) base = args.definition;
      else base = { sections: [{ id: 'section-1', title: 'Section 1', fields: [] }], submitButtonLabel: 'Submit', appearance: { themeColor: '#C8262A', gradient: true, showTitle: true } };
      const form: Record<string, any> = JSON.parse(JSON.stringify(base));
      for (const k of ['emailNotifications', 'webhookEnabled', 'webhookUrl', 'webhookSecret', 'id', 'slug']) delete form[k];
      form.title = args.title;
      if (args.description !== undefined) form.description = args.description;
      if (!args.copyFrom && !args.definition && !form.description) form.description = '';
      const hash = createHash('sha256').update(stableStringify(args)).digest('hex').slice(0, 6);
      const slugPart = args.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'form';
      const id = `${slugPart}-${hash}`;
      const existing = await readDoc(ctx.db, `surveys/${id}`);
      if (existing) throw new ToolError(`A form with id ${id} already exists (this exact form was already created).`);
      const problems = validateForm(form).filter((p) => !p.startsWith('The form needs at least one section'));
      return {
        summary: `Create form "${args.title}" (id ${id})${args.copyFrom ? `, copied from ${args.copyFrom}` : ''}. Public link: /survey/${id}`,
        ops: [{ type: 'doc', path: `surveys/${id}`, before: null, after: form as any }],
        warnings: problems,
      };
    },
  }),

  defineWrite({
    name: 'form_update',
    title: 'Edit a form',
    description:
      'Change a form: `set` changes top-level settings (title, description, submitButtonLabel, appearance, thankYouSettings, multiStep, respondentConfirmation, …; null removes a key), `operations` add, edit, move or remove sections and questions. Question ids cannot change because past answers are stored under them. Where responses are emailed or sent is NOT editable here (see form_update_routing).',
    scope: 'forms:write',
    input: {
      id: formId,
      set: z.record(z.any()).optional(),
      operations: z.array(operation).max(200).optional(),
    },
    plan: async (ctx, args) => {
      if (!args.set && !args.operations?.length) throw new ToolError('Nothing to change: give `set` and/or `operations`.');
      const before = await loadForm(ctx, args.id);
      const { form, warnings } = editForm(before, args.set, args.operations as FormOperation[] | undefined);
      const problems = validateForm(form);
      const introduced = problems.filter((p) => !validateForm(before).includes(p));
      if (introduced.length) throw new ToolError(`This edit would break the form:\n- ${introduced.join('\n- ')}`);
      return {
        summary: `Edit form "${before.title}" (${args.id}): ${[args.set ? `set ${Object.keys(args.set).join(', ')}` : '', args.operations?.length ? `${args.operations.length} section/question change(s)` : ''].filter(Boolean).join('; ')}`,
        ops: [{ type: 'doc', path: `surveys/${args.id}`, before: before as any, after: form as any }],
        warnings,
      };
    },
  }),

  defineWrite({
    name: 'form_delete',
    title: 'Delete a form',
    description: 'Delete a form definition. Its stored responses are kept but no longer reachable from the dashboard. Can be undone with change_revert.',
    scope: 'forms:write',
    destructive: true,
    input: { id: formId },
    plan: async (ctx, { id }) => {
      const before = await loadForm(ctx, id);
      const responses = await responseCount(ctx.db, id);
      return {
        summary: `Delete form "${before.title}" (${id})`,
        ops: [{ type: 'doc', path: `surveys/${id}`, before: before as any, after: null }],
        warnings: responses > 0 ? [`This form has stored responses. They stay in the database but the dashboard will no longer show them until the form is restored.`] : [],
      };
    },
  }),
];
