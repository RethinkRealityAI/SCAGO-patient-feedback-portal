/**
 * Pure edits to a form definition (a `surveys/{id}` document), used by the
 * MCP form tools. Kept free of Firestore so every rule here is unit tested.
 */
import { ROUTING_KEYS } from './phi';
import { ToolError } from './types';

/** Question types the survey editor understands (src/components/survey-editor.tsx). */
export const FIELD_TYPES = [
  'text', 'textarea', 'email', 'phone', 'url', 'date', 'time', 'time-amount', 'number', 'digital-signature',
  'select', 'radio', 'checkbox', 'slider', 'rating', 'nps', 'group', 'boolean-checkbox', 'anonymous-toggle',
  'province-ca', 'city-on', 'hospital-on', 'department-on', 'duration-hm', 'duration-dh', 'file-upload',
  'multi-text', 'matrix-single', 'matrix-multiple', 'matrix-text', 'likert-scale', 'pain-scale', 'calculated',
  'ranking', 'datetime', 'color', 'range', 'percentage', 'currency', 'logo', 'text-block', 'paypal-membership',
  'paypal-payment',
] as const;

/** Top-level form keys a form edit may not set. Routing has its own tool; ids are fixed. */
export const PROTECTED_FORM_KEYS: readonly string[] = [...ROUTING_KEYS, 'id'];

export type FormOperation =
  | { op: 'add_section'; section: Record<string, any>; index?: number }
  | { op: 'update_section'; sectionId: string; changes: Record<string, any> }
  | { op: 'remove_section'; sectionId: string }
  | { op: 'move_section'; sectionId: string; index: number }
  | { op: 'add_field'; sectionId: string; field: Record<string, any>; index?: number; groupId?: string }
  | { op: 'update_field'; fieldId: string; changes: Record<string, any> }
  | { op: 'remove_field'; fieldId: string }
  | { op: 'move_field'; fieldId: string; sectionId: string; index?: number; groupId?: string };

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v ?? null));
}

function insertAt<T>(list: T[], item: T, index?: number): void {
  const i = index === undefined || index < 0 || index > list.length ? list.length : index;
  list.splice(i, 0, item);
}

interface FieldLocation {
  list: any[];
  index: number;
  field: any;
}

function findField(sections: any[], fieldId: string): FieldLocation | null {
  const walk = (list: any[]): FieldLocation | null => {
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      if (f?.id === fieldId) return { list, index: i, field: f };
      if (Array.isArray(f?.fields)) {
        const inner = walk(f.fields);
        if (inner) return inner;
      }
    }
    return null;
  };
  for (const s of sections) {
    const hit = walk(s?.fields || []);
    if (hit) return hit;
  }
  return null;
}

function targetList(sections: any[], sectionId: string, groupId?: string): any[] {
  const section = sections.find((s) => s?.id === sectionId);
  if (!section) throw new ToolError(`No section with id "${sectionId}".`);
  section.fields = Array.isArray(section.fields) ? section.fields : [];
  if (!groupId) return section.fields;
  const group = findField([section], groupId);
  if (!group || group.field.type !== 'group') throw new ToolError(`No group question "${groupId}" in section "${sectionId}".`);
  group.field.fields = Array.isArray(group.field.fields) ? group.field.fields : [];
  return group.field.fields;
}

export function allFieldIds(sections: any[]): string[] {
  const ids: string[] = [];
  const walk = (list: any[]) => {
    for (const f of list || []) {
      if (typeof f?.id === 'string') ids.push(f.id);
      if (Array.isArray(f?.fields)) walk(f.fields);
    }
  };
  for (const s of sections || []) walk(s?.fields || []);
  return ids;
}

/** Problems that would break the form for respondents or the dashboard. */
export function validateForm(form: Record<string, any>): string[] {
  const problems: string[] = [];
  if (!form.title || typeof form.title !== 'string') problems.push('The form needs a title.');
  const sections = form.sections;
  if (!Array.isArray(sections) || sections.length === 0) {
    problems.push('The form needs at least one section.');
    return problems;
  }
  const sectionIds = new Set<string>();
  for (const s of sections) {
    if (!s || typeof s.id !== 'string' || !ID_RE.test(s.id)) problems.push(`Section id ${JSON.stringify(s?.id)} is missing or invalid.`);
    else if (sectionIds.has(s.id)) problems.push(`Section id "${s.id}" is used twice.`);
    else sectionIds.add(s.id);
  }
  const seen = new Set<string>();
  const walk = (list: any[], where: string) => {
    for (const f of list || []) {
      if (!f || typeof f.id !== 'string' || !ID_RE.test(f.id)) {
        problems.push(`A question in ${where} has a missing or invalid id (${JSON.stringify(f?.id)}).`);
        continue;
      }
      if (seen.has(f.id)) problems.push(`Question id "${f.id}" is used twice; ids must be unique across the form.`);
      seen.add(f.id);
      if (!(FIELD_TYPES as readonly string[]).includes(f.type)) problems.push(`Question "${f.id}" has unknown type ${JSON.stringify(f.type)}.`);
      if (f.type !== 'group' && f.type !== 'text-block' && f.type !== 'logo' && !f.label) problems.push(`Question "${f.id}" needs a label.`);
      if (['select', 'radio', 'checkbox'].includes(f.type) && (!Array.isArray(f.options) || f.options.length === 0)) {
        problems.push(`Question "${f.id}" (${f.type}) needs at least one option.`);
      }
      if (Array.isArray(f.fields)) walk(f.fields, `group "${f.id}"`);
    }
  };
  for (const s of sections) walk(s?.fields || [], `section "${s?.id}"`);
  const ids = new Set(seen);
  for (const id of seen) {
    const f = findField(sections, id)!.field;
    if (f.conditionField && !ids.has(f.conditionField)) problems.push(`Question "${id}" depends on "${f.conditionField}", which does not exist.`);
  }
  return problems;
}

/** Apply top-level settings and structural operations, returning a new form. */
export function editForm(
  current: Record<string, any>,
  set: Record<string, any> | undefined,
  operations: FormOperation[] | undefined,
): { form: Record<string, any>; warnings: string[] } {
  const form = clone(current) as Record<string, any>;
  const warnings: string[] = [];

  for (const [key, value] of Object.entries(set || {})) {
    if (PROTECTED_FORM_KEYS.includes(key)) {
      throw new ToolError(`"${key}" decides where responses are sent (or is fixed); use form_update_routing for it.`);
    }
    if (value === null) delete form[key];
    else form[key] = clone(value);
  }

  form.sections = Array.isArray(form.sections) ? form.sections : [];
  const sections = form.sections as any[];

  for (const op of operations || []) {
    switch (op.op) {
      case 'add_section': {
        const section = clone(op.section);
        if (!section.id) section.id = `section-${sections.length + 1}`;
        section.fields = Array.isArray(section.fields) ? section.fields : [];
        if (sections.some((s) => s.id === section.id)) throw new ToolError(`A section "${section.id}" already exists.`);
        insertAt(sections, section, op.index);
        break;
      }
      case 'update_section': {
        const s = sections.find((x) => x.id === op.sectionId);
        if (!s) throw new ToolError(`No section with id "${op.sectionId}".`);
        for (const [k, v] of Object.entries(op.changes || {})) {
          if (k === 'id') throw new ToolError('A section id cannot be changed.');
          if (v === null) delete s[k];
          else s[k] = clone(v);
        }
        break;
      }
      case 'remove_section': {
        const i = sections.findIndex((x) => x.id === op.sectionId);
        if (i < 0) throw new ToolError(`No section with id "${op.sectionId}".`);
        const removed = allFieldIds([sections[i]]);
        if (removed.length) warnings.push(`Removing section "${op.sectionId}" removes ${removed.length} question(s): ${removed.join(', ')}. Past answers stay stored but stop showing in the dashboard.`);
        sections.splice(i, 1);
        break;
      }
      case 'move_section': {
        const i = sections.findIndex((x) => x.id === op.sectionId);
        if (i < 0) throw new ToolError(`No section with id "${op.sectionId}".`);
        const [s] = sections.splice(i, 1);
        insertAt(sections, s, op.index);
        break;
      }
      case 'add_field': {
        const field = clone(op.field);
        if (allFieldIds(sections).includes(field.id)) throw new ToolError(`A question "${field.id}" already exists.`);
        insertAt(targetList(sections, op.sectionId, op.groupId), field, op.index);
        break;
      }
      case 'update_field': {
        const hit = findField(sections, op.fieldId);
        if (!hit) throw new ToolError(`No question with id "${op.fieldId}".`);
        for (const [k, v] of Object.entries(op.changes || {})) {
          if (k === 'id') throw new ToolError('A question id cannot be changed: past answers are stored under it.');
          if (k === 'type' && v !== hit.field.type) warnings.push(`Changing "${op.fieldId}" from ${hit.field.type} to ${v} can make past answers display oddly.`);
          if (v === null) delete hit.field[k];
          else hit.field[k] = clone(v);
        }
        break;
      }
      case 'remove_field': {
        const hit = findField(sections, op.fieldId);
        if (!hit) throw new ToolError(`No question with id "${op.fieldId}".`);
        warnings.push(`Removing "${op.fieldId}": past answers stay stored but stop showing in the dashboard.`);
        hit.list.splice(hit.index, 1);
        break;
      }
      case 'move_field': {
        const hit = findField(sections, op.fieldId);
        if (!hit) throw new ToolError(`No question with id "${op.fieldId}".`);
        const dest = targetList(sections, op.sectionId, op.groupId);
        const [f] = hit.list.splice(hit.index, 1);
        insertAt(dest, f, op.index);
        break;
      }
      default:
        throw new ToolError(`Unknown operation ${JSON.stringify((op as any)?.op)}.`);
    }
  }

  // Conditions that point at a removed question would hide questions for good.
  const ids = new Set(allFieldIds(sections));
  for (const id of ids) {
    const f = findField(sections, id)!.field;
    if (f.conditionField && !ids.has(f.conditionField)) {
      warnings.push(`Question "${id}" shows only when "${f.conditionField}" is answered, but that question no longer exists.`);
    }
  }
  return { form, warnings };
}

/** A readable outline of a form: sections and questions without every setting. */
export function outlineForm(form: Record<string, any>) {
  const fieldOutline = (f: any): any => ({
    id: f.id,
    type: f.type,
    label: f.label,
    ...(f.validation?.required ? { required: true } : {}),
    ...(Array.isArray(f.options) ? { options: f.options.map((o: any) => o.value ?? o.label) } : {}),
    ...(f.conditionField ? { showsWhen: { field: f.conditionField, equals: f.conditionValues ?? f.conditionValue } } : {}),
    ...(Array.isArray(f.fields) ? { fields: f.fields.map(fieldOutline) } : {}),
  });
  return {
    title: form.title,
    description: form.description,
    sections: (form.sections || []).map((s: any) => ({
      id: s.id,
      title: s.title,
      questions: (s.fields || []).map(fieldOutline),
    })),
  };
}
