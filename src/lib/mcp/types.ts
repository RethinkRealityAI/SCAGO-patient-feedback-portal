import type { z } from 'zod';
import type { McpScope } from './scopes';
import type { Plan } from './plan';
import type { TokenRecord } from './tokens';

export interface McpContext {
  token: TokenRecord;
  db: FirebaseFirestore.Firestore;
  auth: import('firebase-admin/auth').Auth;
  /** Shown as updatedBy on config documents, e.g. "mcp:Claude (dapo@…)". */
  actor: string;
  /** The portal's public origin, for links in emails. */
  origin: string;
}

interface BaseTool<S extends z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  scope: McpScope;
  input: S;
}

export interface ReadTool<S extends z.ZodRawShape = z.ZodRawShape> extends BaseTool<S> {
  mode: 'read';
  run: (ctx: McpContext, args: z.objectOutputType<S, z.ZodTypeAny>) => Promise<unknown>;
}

export interface WriteTool<S extends z.ZodRawShape = z.ZodRawShape> extends BaseTool<S> {
  mode: 'write';
  /** Deletes something or changes who can see patient data. */
  destructive?: boolean;
  plan: (ctx: McpContext, args: z.objectOutputType<S, z.ZodTypeAny>) => Promise<Plan>;
}

export type McpTool = ReadTool<any> | WriteTool<any>;

/** Error whose message is safe and useful to show to the model. */
export class ToolError extends Error {}

export function defineRead<S extends z.ZodRawShape>(t: Omit<ReadTool<S>, 'mode'>): ReadTool<S> {
  return { ...t, mode: 'read' };
}

export function defineWrite<S extends z.ZodRawShape>(t: Omit<WriteTool<S>, 'mode'>): WriteTool<S> {
  return { ...t, mode: 'write' };
}
