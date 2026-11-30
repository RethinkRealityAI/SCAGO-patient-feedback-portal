import { readFileSync, readdirSync, statSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { createHash } from 'crypto';
import { diffJson, encodeValue, decodeValue, stableStringify } from './serialize';
import { byMonth, suppress, suppressAll, findCityFieldId } from './stats';
import { checkConfirmCode, invertOps, makeConfirmCode, type Plan } from './plan';
import { editForm, validateForm, outlineForm } from './forms-edit';
import { isPhiPath, maskSecrets, PHI_COLLECTIONS } from './phi';
import { isAllowedEmail } from './config';
import { isAllowedRedirectUri, pkceMatches } from './oauth';
import { parseScopes, DEFAULT_SCOPES } from './scopes';
import { ToolError } from './types';

const form = () => ({
  title: 'Test form',
  emailNotifications: { enabled: true, recipients: ['info@sicklecellanemia.ca'] },
  sections: [
    {
      id: 's1',
      title: 'About you',
      fields: [
        { id: 'name', type: 'text', label: 'Name' },
        { id: 'loc', type: 'group', fields: [{ id: 'city', type: 'city-on', label: 'City' }] },
        { id: 'visit', type: 'radio', label: 'Visit?', options: [{ id: 'a', label: 'Yes', value: 'yes' }] },
        { id: 'why', type: 'textarea', label: 'Why?', conditionField: 'visit', conditionValue: 'yes' },
      ],
    },
  ],
});

describe('serialize', () => {
  it('round-trips timestamps and hashes key order independently', () => {
    const ts = { seconds: 1, nanoseconds: 0, toDate: () => new Date('2026-01-02T03:04:05.000Z') };
    const enc = encodeValue({ b: 1, a: { when: ts, d: new Date('2026-01-01T00:00:00Z') }, skip: undefined });
    expect(enc).toEqual({ b: 1, a: { when: { __type: 'timestamp', iso: '2026-01-02T03:04:05.000Z' }, d: { __type: 'timestamp', iso: '2026-01-01T00:00:00.000Z' } } });
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }));
    const dec = decodeValue(enc as any) as any;
    expect(dec.a.when).toBeInstanceOf(Date);
  });

  it('diffs id lists by id, including reorders and removals', () => {
    const before = form();
    const after = form();
    after.sections[0].fields.reverse();
    after.sections[0].fields = after.sections[0].fields.filter((f) => f.id !== 'name');
    after.title = 'Renamed';
    const d = diffJson(before, after);
    expect(d).toContainEqual({ path: 'title', change: 'changed', before: 'Test form', after: 'Renamed' });
    expect(d.some((e) => e.path === 'sections[id=s1].fields[id=name]' && e.change === 'removed')).toBe(true);
    expect(d.some((e) => e.path.endsWith('(order)'))).toBe(true);
  });
});

describe('statistics suppression', () => {
  it('hides counts from 1 to 4', () => {
    expect(suppress(0)).toBe(0);
    expect(suppress(3)).toBe('<5');
    expect(suppress(5)).toBe(5);
    expect(suppressAll({ GTA: 12, North: 2 })).toEqual({ GTA: 12, North: '<5' });
  });

  it('buckets by month for the window only', () => {
    const now = new Date('2026-11-15T00:00:00Z');
    const dates = [...Array(6)].map(() => new Date('2026-11-02T00:00:00Z')).concat([new Date('2026-10-01T00:00:00Z'), new Date('2020-01-01')]);
    expect(byMonth(dates, 2, now)).toEqual({ '2026-10': '<5', '2026-11': 6 });
  });

  it('finds the city question inside groups', () => {
    expect(findCityFieldId(form())).toBe('city');
  });
});

describe('confirmation codes', () => {
  const plan: Plan = { summary: 'x', ops: [{ type: 'doc', path: 'config/regions', before: { regions: ['A'] }, after: { regions: ['A', 'B'] } }] };
  it('accepts the same plan and refuses a changed plan, another tool or token, or an expired code', () => {
    const { code } = makeConfirmCode('secret', 'tok1', 'regions_set', plan, 15, 1_000_000);
    expect(checkConfirmCode('secret', 'tok1', 'regions_set', plan, code, 1_000_000)).toEqual({ ok: true });
    const changed: Plan = { ...plan, ops: [{ ...plan.ops[0], before: { regions: ['A', 'C'] } } as any] };
    expect(checkConfirmCode('secret', 'tok1', 'regions_set', changed, code, 1_000_000)).toEqual({ ok: false, reason: 'mismatch' });
    expect(checkConfirmCode('secret', 'tok2', 'regions_set', plan, code, 1_000_000)).toEqual({ ok: false, reason: 'mismatch' });
    expect(checkConfirmCode('secret', 'tok1', 'form_delete', plan, code, 1_000_000)).toEqual({ ok: false, reason: 'mismatch' });
    expect(checkConfirmCode('secret', 'tok1', 'regions_set', plan, code, 1_000_000 + 16 * 60_000)).toEqual({ ok: false, reason: 'expired' });
    expect(checkConfirmCode('secret', 'tok1', 'regions_set', plan, 'junk', 1_000_000)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('inverts a change for undo', () => {
    const inv = invertOps([{ type: 'doc', path: 'a/b', before: null, after: { x: 1 } }, { type: 'auth-user', email: 'e@x', before: { role: 'admin', disabled: false }, after: { role: 'participant', disabled: false } }]);
    expect(inv[0]).toMatchObject({ type: 'auth-user', before: { role: 'participant' }, after: { role: 'admin' } });
    expect(inv[1]).toMatchObject({ type: 'doc', before: { x: 1 }, after: null });
  });
});

describe('form edits', () => {
  it('adds, updates, moves and removes questions', () => {
    const { form: out, warnings } = editForm(form(), { title: 'New title' }, [
      { op: 'add_field', sectionId: 's1', field: { id: 'phone', type: 'phone', label: 'Phone' }, groupId: 'loc' },
      { op: 'update_field', fieldId: 'name', changes: { label: 'Full name', validation: { required: true } } },
      { op: 'add_section', section: { id: 's2', title: 'More' } },
      { op: 'move_field', fieldId: 'name', sectionId: 's2' },
      { op: 'remove_field', fieldId: 'visit' },
    ]);
    expect(out.title).toBe('New title');
    expect(out.sections[0].fields[0].fields.map((f: any) => f.id)).toEqual(['city', 'phone']);
    expect(out.sections[1].fields[0]).toMatchObject({ id: 'name', label: 'Full name' });
    expect(warnings.some((w) => w.includes('"why" shows only when "visit"'))).toBe(true);
  });

  it('never lets a form edit change where responses go, or a question id', () => {
    expect(() => editForm(form(), { emailNotifications: { recipients: ['x@evil.com'] } }, [])).toThrow(ToolError);
    expect(() => editForm(form(), { webhookUrl: 'https://evil.com' }, [])).toThrow(ToolError);
    expect(() => editForm(form(), undefined, [{ op: 'update_field', fieldId: 'name', changes: { id: 'x' } }])).toThrow(/cannot be changed/);
    expect(() => editForm(form(), undefined, [{ op: 'add_field', sectionId: 's1', field: { id: 'city', type: 'text', label: 'Dup' } }])).toThrow(/already exists/);
  });

  it('validates forms', () => {
    expect(validateForm(form())).toEqual([]);
    const bad = form();
    (bad.sections[0].fields as any[]).push({ id: 'city', type: 'nope', label: '' }, { id: 'pick', type: 'select', label: 'Pick' });
    const problems = validateForm(bad);
    expect(problems.join('\n')).toMatch(/used twice/);
    expect(problems.join('\n')).toMatch(/unknown type/);
    expect(problems.join('\n')).toMatch(/at least one option/);
  });

  it('outlines a form', () => {
    expect(outlineForm(form()).sections[0].questions[3]).toMatchObject({ id: 'why', showsWhen: { field: 'visit', equals: 'yes' } });
  });
});

describe('PHI boundary', () => {
  it('recognises patient-level paths', () => {
    expect(isPhiPath('patients/abc')).toBe(true);
    expect(isPhiPath('surveys/f1/submissions/s1')).toBe(true);
    expect(isPhiPath('surveys/f1')).toBe(false);
    expect(isPhiPath('config/regions')).toBe(false);
  });

  it('masks secrets', () => {
    expect(maskSecrets({ webhookUrl: 'https://a', webhookSecret: 'abc', nested: [{ secret: 's' }] })).toEqual({ webhookUrl: 'https://a', webhookSecret: '••••••', nested: [{ secret: '••••••' }] });
  });

  it('only stats.ts and phi.ts name patient-level collections', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = path.join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(f) && !f.endsWith('.test.ts')) files.push(p);
      }
    };
    walk(__dirname);
    walk(path.join(__dirname, '../../app/api/mcp'));
    walk(path.join(__dirname, '../../app/admin/mcp'));
    const allowed = ['stats.ts', 'phi.ts'];
    const offenders: string[] = [];
    for (const file of files) {
      if (allowed.includes(path.basename(file))) continue;
      const src = readFileSync(file, 'utf8');
      for (const c of PHI_COLLECTIONS) {
        if (new RegExp(`(collection|doc)\\(\\s*['\`"]${c}['\`"/]`).test(src) || src.includes(`'${c}/`) || src.includes(`\`${c}/`)) offenders.push(`${path.basename(file)}: ${c}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('access rules', () => {
  it('limits email domains', () => {
    expect(isAllowedEmail('a@sicklecellanemia.ca', ['sicklecellanemia.ca'])).toBe(true);
    expect(isAllowedEmail('a@sicklecellanemia.ca.evil.com', ['sicklecellanemia.ca'])).toBe(false);
    expect(isAllowedEmail('a@gmail.com', ['sicklecellanemia.ca'])).toBe(false);
  });

  it('checks OAuth redirects and PKCE', () => {
    expect(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(isAllowedRedirectUri('http://localhost:3000/cb')).toBe(true);
    expect(isAllowedRedirectUri('http://evil.com/cb')).toBe(false);
    expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false);
    const verifier = 'a'.repeat(50);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    expect(pkceMatches(verifier, challenge)).toBe(true);
    expect(pkceMatches('b'.repeat(50), challenge)).toBe(false);
  });

  it('parses scopes and keeps sensitive ones off by default', () => {
    expect(parseScopes('read forms:write bogus')).toEqual(['read', 'forms:write']);
    expect(DEFAULT_SCOPES).not.toContain('routing:write');
    expect(DEFAULT_SCOPES).not.toContain('users:write');
  });
});
