/**
 * End-to-end check of the MCP protocol and the preview -> confirm -> undo
 * flow, against an in-memory stand-in for Firestore and Firebase Auth.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

// ---- tiny in-memory Firestore ----
const store = new Map<string, any>();
const clone = (v: any) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
function docRef(path: string): any {
  return {
    path,
    id: path.split('/').pop(),
    get: async () => ({ exists: store.has(path), data: () => clone(store.get(path)), get: (k: string) => store.get(path)?.[k], id: path.split('/').pop(), ref: docRef(path) }),
    set: async (data: any, opts?: any) => void store.set(path, opts?.merge ? { ...(store.get(path) || {}), ...clone(data) } : clone(data)),
    collection: (name: string) => collRef(`${path}/${name}`),
  };
}
let autoId = 0;
function collRef(path: string): any {
  const docs = () => [...store.keys()].filter((k) => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/')).map((k) => docRef(k));
  const query: any = {
    get: async () => {
      const snaps = await Promise.all(docs().map((d) => d.get()));
      return { docs: snaps, size: snaps.length, empty: snaps.length === 0 };
    },
    count: () => ({ get: async () => ({ data: () => ({ count: docs().length }) }) }),
    orderBy: () => query,
    limit: () => query,
    select: () => query,
    where: () => query,
    add: async (data: any) => docRef(`${path}/auto${++autoId}`).set(data),
    doc: (id?: string) => docRef(`${path}/${id ?? `auto${++autoId}`}`),
  };
  return query;
}
const fakeDb: any = {
  doc: (p: string) => docRef(p),
  collection: (name: string) => collRef(name),
  runTransaction: async (fn: any) =>
    fn({
      get: (ref: any) => ref.get(),
      set: (ref: any, data: any) => store.set(ref.path, clone(data)),
      delete: (ref: any) => store.delete(ref.path),
    }),
};
const users = new Map<string, any>();
const fakeAuth: any = {
  getUserByEmail: async (email: string) => {
    const u = [...users.values()].find((x) => x.email === email);
    if (!u) throw Object.assign(new Error('nope'), { code: 'auth/user-not-found' });
    return u;
  },
  getUser: async (uid: string) => users.get(uid),
  listUsers: async () => ({ users: [...users.values()] }),
  setCustomUserClaims: async (uid: string, claims: any) => void (users.get(uid).customClaims = claims),
  updateUser: async (uid: string, upd: any) => void Object.assign(users.get(uid), upd),
  revokeRefreshTokens: async () => {},
  createUser: async (u: any) => {
    const uid = `u${users.size + 1}`;
    users.set(uid, { uid, ...u, customClaims: {}, metadata: {} });
    return users.get(uid);
  },
  deleteUser: async (uid: string) => void users.delete(uid),
};

vi.mock('@/lib/firebase-admin', () => ({ getAdminFirestore: () => fakeDb, getAdminAuth: () => fakeAuth }));
process.env.MCP_SIGNING_SECRET = 'test-secret';
process.env.MCP_ALLOWED_EMAIL_DOMAINS = 'sicklecellanemia.ca';

async function connect(scopes: string[]) {
  const { createMcpServer } = await import('./server');
  const token: any = { id: 'tok1', name: 'Test', scopes, createdBy: 'dapo@sicklecellanemia.ca', createdByUid: 'u1', expiresAt: '2099-01-01', source: 'manual', hint: 'x' };
  const server = createMcpServer({ token, db: fakeDb, auth: fakeAuth, actor: 'mcp:Test', origin: 'https://portal.test' }, {});
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  const call = async (name: string, args: any = {}) => {
    const res: any = await client.callTool({ name, arguments: args });
    const text = res.content[0].text;
    let body: any = text;
    try { body = JSON.parse(text); } catch {}
    return { isError: !!res.isError, body };
  };
  return { client, call };
}

beforeEach(() => {
  store.clear();
  users.clear();
  users.set('u1', { uid: 'u1', email: 'dapo@sicklecellanemia.ca', customClaims: { role: 'super-admin' }, disabled: false, metadata: {} });
  users.set('u2', { uid: 'u2', email: 'staff@sicklecellanemia.ca', customClaims: { role: 'admin' }, disabled: false, metadata: {} });
  store.set('surveys/f1', { title: 'Feedback', emailNotifications: { enabled: true, recipients: ['info@sicklecellanemia.ca'] }, sections: [{ id: 's1', title: 'S', fields: [{ id: 'name', type: 'text', label: 'Name' }] }] });
  store.set('surveys/f1/submissions/x1', { name: 'A Patient', submittedAt: '2026-11-01' });
  store.set('patients/p1', { fullName: 'A Patient', region: 'GTA' });
});

describe('MCP server', () => {
  it('lists only the tools the token may use', async () => {
    const { client } = await connect(['read']);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('forms_list');
    expect(names).not.toContain('form_update');
    expect(names).not.toContain('user_set_role');
    const all = (await (await connect(['read', 'forms:write', 'regions:write', 'users:write', 'settings:write', 'routing:write'])).client.listTools()).tools;
    expect(all.length).toBeGreaterThan(25);
    expect(all.find((t) => t.name === 'form_delete')?.annotations?.destructiveHint).toBe(true);
  });

  it('previews, applies with the code, refuses a stale code, and undoes', async () => {
    const { call } = await connect(['read', 'forms:write']);
    const args = { id: 'f1', set: { title: 'Patient feedback' }, operations: [{ op: 'add_field', sectionId: 's1', field: { id: 'email', type: 'email', label: 'Email' } }] };

    const preview = await call('form_update', args);
    expect(preview.body.status).toBe('preview');
    expect(store.get('surveys/f1').title).toBe('Feedback'); // nothing written yet

    const wrong = await call('form_update', { ...args, set: { title: 'Other' }, confirm: preview.body.confirm });
    expect(wrong.body.status).toBe('preview');
    expect(store.get('surveys/f1').title).toBe('Feedback');

    const applied = await call('form_update', { ...args, confirm: preview.body.confirm });
    expect(applied.body.status).toBe('applied');
    expect(store.get('surveys/f1').title).toBe('Patient feedback');
    expect(store.get('surveys/f1').sections[0].fields).toHaveLength(2);

    // Replaying the same call can't apply twice.
    const again = await call('form_update', { ...args, confirm: preview.body.confirm });
    expect(again.isError).toBe(true);
    expect(again.body).toMatch(/already exists/);
    expect(store.get('surveys/f1').sections[0].fields).toHaveLength(2);

    const undoPreview = await call('change_revert', { changeId: applied.body.changeId });
    const undone = await call('change_revert', { changeId: applied.body.changeId, confirm: undoPreview.body.confirm });
    expect(undone.body.status).toBe('applied');
    expect(store.get('surveys/f1').title).toBe('Feedback');

    const audit = [...store.entries()].filter(([k]) => k.startsWith('mcp_audit_log/')).map(([, v]) => v.mode);
    expect(audit).toEqual(expect.arrayContaining(['preview', 'apply']));
  });

  it('keeps routing out of form edits and out-of-domain recipients out of routing', async () => {
    const { call } = await connect(['read', 'forms:write', 'routing:write']);
    const edit = await call('form_update', { id: 'f1', set: { emailNotifications: { recipients: ['me@gmail.com'] } } });
    expect(edit.isError).toBe(true);
    const routing = await call('form_update_routing', { id: 'f1', recipients: ['info@sicklecellanemia.ca', 'me@gmail.com'] });
    expect(routing.isError).toBe(true);
    expect(routing.body).toMatch(/approved domain/);
    const hook = await call('form_update_routing', { id: 'f1', webhookUrl: 'https://example.com/hook', webhookEnabled: true });
    expect(hook.isError).toBe(true);
  });

  it('never returns patient data: form reads exclude responses, stats are suppressed', async () => {
    const { call } = await connect(['read']);
    const full = await call('form_get', { id: 'f1', format: 'full' });
    expect(JSON.stringify(full.body)).not.toContain('A Patient');
    const stats = await call('stats_patients', { months: 3 });
    expect(JSON.stringify(stats.body)).not.toContain('A Patient');
    expect(stats.body.patients.total).toBe('<5');
  });

  it('guards admin roles by domain and protects the token owner', async () => {
    const { call } = await connect(['read', 'users:write']);
    const outside = await call('user_invite', { email: 'someone@gmail.com', role: 'admin' });
    expect(outside.isError).toBe(true);
    const self = await call('user_set_role', { email: 'dapo@sicklecellanemia.ca', role: 'admin' });
    expect(self.isError).toBe(true);
    const inv = await call('user_invite', { email: 'Hamilton@sicklecellanemia.ca', name: 'Danielle Forrest', role: 'participant', regions: ['Hamilton-Wentworth'], pages: ['patient-management'] });
    expect(inv.body.alsoSends).toMatch(/hamilton@sicklecellanemia.ca/);
    const created = await call('user_invite', { email: 'Hamilton@sicklecellanemia.ca', name: 'Danielle Forrest', role: 'participant', regions: ['Hamilton-Wentworth'], pages: ['patient-management'], confirm: inv.body.confirm });
    expect(created.body.status).toBe('applied');
    expect(created.body.email).toMatch(/NOT sent/); // no SMTP in tests
    expect([...users.values()].find((u) => u.email === 'hamilton@sicklecellanemia.ca')?.customClaims).toEqual({ role: 'participant' });
    expect(store.get('config/page_permissions').regionsByEmail['hamilton@sicklecellanemia.ca']).toEqual(['Hamilton-Wentworth']);
    const p = await call('user_set_disabled', { email: 'staff@sicklecellanemia.ca', disabled: true });
    const done = await call('user_set_disabled', { email: 'staff@sicklecellanemia.ca', disabled: true, confirm: p.body.confirm });
    expect(done.body.status).toBe('applied');
    expect(users.get('u2').disabled).toBe(true);
  });
});
