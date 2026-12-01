/**
 * The write engine behind every MCP write tool.
 *
 * A write tool never writes directly. It returns a Plan: the exact state of
 * each document (or login account) before and after. The runner then
 *  1. shows the plan as a diff with a signed confirmation code (preview);
 *  2. on a call that repeats the same inputs plus that code, rebuilds the plan
 *     from the current data, checks the code still matches (so nothing changed
 *     in between), applies it, and records a before/after snapshot in
 *     `mcp_changes` so it can be undone.
 */
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { assertNotPhiPath } from './phi';
import { diffJson, decodeValue, encodeValue, stableStringify, type DiffEntry } from './serialize';

export const CHANGES_COLLECTION = 'mcp_changes';

export type JsonValue = ReturnType<typeof encodeValue>;

export interface AuthState {
  role: string;
  disabled: boolean;
  displayName?: string | null;
}

export type Op =
  | {
      type: 'doc';
      path: string;
      /** Encoded document before the change, or null if it does not exist. */
      before: JsonValue | null;
      /** Encoded document after the change, or null to delete it. */
      after: JsonValue | null;
      /** Add updatedAt/updatedBy when writing (config docs keep these). */
      stamp?: boolean;
    }
  | {
      type: 'auth-user';
      email: string;
      /** Known for existing accounts; assigned on create. */
      uid?: string;
      before: AuthState | null;
      after: AuthState | null;
    };

export interface Plan {
  summary: string;
  ops: Op[];
  warnings?: string[];
  /** Set when the change cannot be fully undone; shown in the preview. */
  irreversible?: string;
  /** Something the portal sends after the change (or on its own). Covered by the confirmation code. */
  followUp?: { welcomeEmail?: { email: string; name?: string | null; isReset?: boolean } };
}

// ---------- confirmation codes ----------

export function planFingerprint(plan: Plan): string {
  return createHash('sha256').update(stableStringify(plan.followUp ? { ops: plan.ops, followUp: plan.followUp } : plan.ops)).digest('hex');
}

function sign(secret: string, parts: string[]): string {
  return createHmac('sha256', secret).update(parts.join('|')).digest('base64url').slice(0, 32);
}

export function makeConfirmCode(secret: string, tokenId: string, tool: string, plan: Plan, ttlMinutes: number, now = Date.now()): { code: string; expiresAt: string } {
  const exp = Math.floor(now / 1000) + ttlMinutes * 60;
  const code = `${exp.toString(36)}.${sign(secret, [tokenId, tool, planFingerprint(plan), String(exp)])}`;
  return { code, expiresAt: new Date(exp * 1000).toISOString() };
}

export type CodeCheck = { ok: true } | { ok: false; reason: 'malformed' | 'expired' | 'mismatch' };

export function checkConfirmCode(secret: string, tokenId: string, tool: string, plan: Plan, code: string, now = Date.now()): CodeCheck {
  const [expPart, sig] = (code || '').trim().split('.');
  const exp = parseInt(expPart || '', 36);
  if (!expPart || !sig || !Number.isFinite(exp)) return { ok: false, reason: 'malformed' };
  if (exp * 1000 < now) return { ok: false, reason: 'expired' };
  const want = Buffer.from(sign(secret, [tokenId, tool, planFingerprint(plan), String(exp)]));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: 'mismatch' };
  return { ok: true };
}

// ---------- previews ----------

export interface OpPreview {
  target: string;
  action: 'create' | 'update' | 'delete';
  changes: DiffEntry[] | Record<string, unknown>;
}

export function describeOps(ops: Op[]): OpPreview[] {
  return ops.map((op) => {
    const action = op.before === null ? 'create' : op.after === null ? 'delete' : 'update';
    if (op.type === 'doc') {
      return { target: op.path, action, changes: diffJson(op.before, op.after) };
    }
    return { target: `login account ${op.email}`, action, changes: { before: op.before, after: op.after } };
  });
}

// ---------- reading current state ----------

type Firestore = FirebaseFirestore.Firestore;
type Auth = import('firebase-admin/auth').Auth;

export async function readDoc(db: Firestore, path: string): Promise<JsonValue | null> {
  assertNotPhiPath(path);
  const snap = await db.doc(path).get();
  return snap.exists ? encodeValue(snap.data()) : null;
}

export async function readAuthState(auth: Auth, email: string): Promise<{ uid: string; state: AuthState } | null> {
  try {
    const u = await auth.getUserByEmail(email);
    return {
      uid: u.uid,
      state: { role: String((u.customClaims as any)?.role || 'participant'), disabled: !!u.disabled, displayName: u.displayName ?? null },
    };
  } catch (err: any) {
    if (err?.code === 'auth/user-not-found') return null;
    throw err;
  }
}

/** Ops whose `before` no longer matches what is stored now (shown as warnings in previews). */
export async function staleOps(db: Firestore, auth: Auth, ops: Op[]): Promise<string[]> {
  const stale: string[] = [];
  for (const op of ops) {
    if (op.type === 'doc') {
      const now = await readDoc(db, op.path);
      if (stableStringify(now) !== stableStringify(op.before)) stale.push(op.path);
    } else {
      const now = await readAuthState(auth, op.email);
      if (stableStringify(now?.state ?? null) !== stableStringify(op.before)) stale.push(`login account ${op.email}`);
    }
  }
  return stale;
}

// ---------- applying ----------

export class ConflictError extends Error {}

export interface AppliedResult {
  changeId: string;
  revertible: boolean;
}

export async function applyPlan(
  deps: { db: Firestore; auth: Auth; makeTimestamp: (d: Date) => unknown },
  meta: { tool: string; tokenId: string; tokenName: string; actor: string; revertOf?: string },
  plan: Plan,
): Promise<AppliedResult> {
  const { db, auth } = deps;
  const written: Op[] = [];
  const nowIso = new Date().toISOString();

  for (const op of plan.ops) if (op.type === 'doc') assertNotPhiPath(op.path);

  // Check every document before touching any login account, so a stale
  // preview never leaves an account half-changed. (The transaction below
  // checks them again.)
  for (const op of plan.ops) {
    if (op.type !== 'doc') continue;
    if (stableStringify(await readDoc(db, op.path)) !== stableStringify(op.before)) {
      throw new ConflictError(`${op.path} changed since the preview.`);
    }
  }

  // Login accounts next: these fail on things like an email already in use,
  // and should stop the change before any document is written.
  for (const op of plan.ops) {
    if (op.type !== 'auth-user') continue;
    const current = await readAuthState(auth, op.email);
    if (stableStringify(current?.state ?? null) !== stableStringify(op.before)) {
      throw new ConflictError(`The login account ${op.email} changed since the preview.`);
    }
    if (op.before === null && op.after) {
      const user = await auth.createUser({ email: op.email, displayName: op.after.displayName || undefined, disabled: op.after.disabled, emailVerified: false });
      await auth.setCustomUserClaims(user.uid, { role: op.after.role });
      written.push({ ...op, uid: user.uid });
    } else if (op.after === null && current) {
      await auth.deleteUser(current.uid);
      written.push({ ...op, uid: current.uid });
    } else if (current && op.after) {
      const existing = (await auth.getUser(current.uid)).customClaims || {};
      if (existing.role !== op.after.role) await auth.setCustomUserClaims(current.uid, { ...existing, role: op.after.role });
      const update: Record<string, unknown> = {};
      if (current.state.disabled !== op.after.disabled) update.disabled = op.after.disabled;
      if ((current.state.displayName ?? null) !== (op.after.displayName ?? null)) update.displayName = op.after.displayName || null;
      if (Object.keys(update).length) await auth.updateUser(current.uid, update);
      if (op.after.disabled && !current.state.disabled) await auth.revokeRefreshTokens(current.uid);
      written.push({ ...op, uid: current.uid });
    }
  }

  const docOps = plan.ops.filter((op): op is Extract<Op, { type: 'doc' }> => op.type === 'doc');
  if (docOps.length) {
    const docWritten = await db.runTransaction(async (tx) => {
      const refs = docOps.map((op) => db.doc(op.path));
      const snaps = await Promise.all(refs.map((r) => tx.get(r)));
      snaps.forEach((snap, i) => {
        const now = snap.exists ? encodeValue(snap.data()) : null;
        if (stableStringify(now) !== stableStringify(docOps[i].before)) {
          throw new ConflictError(`${docOps[i].path} changed since the preview.`);
        }
      });
      const out: Op[] = [];
      docOps.forEach((op, i) => {
        if (op.after === null) {
          tx.delete(refs[i]);
          out.push(op);
          return;
        }
        let after = op.after;
        if (op.stamp && after && typeof after === 'object' && !Array.isArray(after)) {
          after = { ...after, updatedAt: nowIso, updatedBy: meta.actor };
        }
        tx.set(refs[i], decodeValue(after, deps.makeTimestamp) as FirebaseFirestore.DocumentData);
        out.push({ ...op, after });
      });
      return out;
    });
    written.push(...docWritten);
  }

  // Record the change so it can be reviewed and undone.
  const opsJson = JSON.stringify(written);
  const revertible = opsJson.length < 900_000;
  const ref = db.collection(CHANGES_COLLECTION).doc();
  await ref.set({
    at: nowIso,
    tool: meta.tool,
    tokenId: meta.tokenId,
    tokenName: meta.tokenName,
    actor: meta.actor,
    summary: plan.summary,
    targets: written.map((op) => (op.type === 'doc' ? op.path : `auth:${op.email}`)),
    ops: revertible ? opsJson : null,
    revertible,
    revertOf: meta.revertOf || null,
    revertedAt: null,
    revertedBy: null,
  });
  if (meta.revertOf) {
    await db.collection(CHANGES_COLLECTION).doc(meta.revertOf).set({ revertedAt: nowIso, revertedBy: ref.id }, { merge: true });
  }
  return { changeId: ref.id, revertible };
}

/** The plan that undoes a recorded change. */
export function invertOps(ops: Op[]): Op[] {
  return [...ops].reverse().map((op) => ({ ...op, before: op.after, after: op.before, ...(op.type === 'doc' ? { stamp: false } : {}) }) as Op);
}
