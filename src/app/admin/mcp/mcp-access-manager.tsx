'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, KeyRound, Loader2, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DEFAULT_SCOPES, MCP_SCOPES, SCOPE_INFO, type McpScope } from '@/lib/mcp/scopes';
import { createMcpToken, getMcpAccessData, revokeMcpToken } from './actions';

type Data = Awaited<ReturnType<typeof getMcpAccessData>>;

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

function tokenStatus(t: Data['tokens'][number]): { label: string; tone: 'default' | 'secondary' | 'destructive' } {
  if (t.revokedAt) return { label: 'Revoked', tone: 'secondary' };
  if (Date.parse(t.expiresAt) < Date.now()) return { label: 'Expired', tone: 'secondary' };
  return { label: 'Active', tone: 'default' };
}

export function McpAccessManager() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<McpScope[]>(DEFAULT_SCOPES);
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await getMcpAccessData());
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const endpoint = typeof window !== 'undefined' ? `${window.location.origin}/api/mcp` : '/api/mcp';

  async function create() {
    setBusy(true);
    setError(null);
    const res = await createMcpToken({ name: name || 'MCP token', scopes, days });
    setBusy(false);
    if ('error' in res) return setError(res.error);
    setNewToken(res.token);
    setName('');
    load();
  }

  async function revoke(id: string, tokenName: string) {
    if (!window.confirm(`Revoke "${tokenName}"? Anything using it stops working immediately.`)) return;
    const res = await revokeMcpToken(id);
    if ('error' in res) setError(res.error);
    load();
  }

  if (!data && !error) {
    return (
      <div className="flex items-center justify-center p-12 text-muted-foreground">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading MCP access…
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-8">
      <div>
        <h1 className="text-2xl font-bold">MCP access</h1>
        <p className="text-muted-foreground">
          Lets Claude (or another MCP client) change forms, regions, users and settings without a code deploy. Patient records and
          form responses never leave the portal: it only ever sees counts.
        </p>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
        </div>
      )}

      {data && !data.enabled && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          The MCP is switched off. Set <code className="mx-1">MCP_ENABLED=true</code> in Netlify&apos;s environment variables and redeploy to turn it on. Tokens can be prepared meanwhile.
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ShieldCheck className="h-5 w-5" /> Connect</CardTitle>
          <CardDescription>
            In claude.ai: Settings → Connectors → Add custom connector, and paste this address. You&apos;ll be sent back here to choose what it may do.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <code className="block break-all rounded bg-muted px-3 py-2 text-sm">{endpoint}</code>
          <p className="mt-2 text-sm text-muted-foreground">For Claude Code or scripts, create a token below and send it as <code>Authorization: Bearer &lt;token&gt;</code>.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><KeyRound className="h-5 w-5" /> Create a token</CardTitle>
          <CardDescription>Give each tool or person its own token so you can revoke one without the others.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {newToken && (
            <div className="space-y-2 rounded-md border border-green-300 bg-green-50 p-3">
              <p className="text-sm font-medium text-green-900">Copy this token now. It won&apos;t be shown again.</p>
              <div className="flex gap-2">
                <code className="flex-1 break-all rounded bg-white px-2 py-1 text-sm">{newToken}</code>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    await navigator.clipboard.writeText(newToken);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }}
                >
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  <span className="ml-1">{copied ? 'Copied' : 'Copy'}</span>
                </Button>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setNewToken(null)}>Done</Button>
            </div>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="mcp-token-name">Name</Label>
              <Input id="mcp-token-name" placeholder="e.g. Claude Code on Dapo's laptop" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mcp-token-days">Expires after</Label>
              <select
                id="mcp-token-days"
                className="h-10 w-full rounded-md border border-input bg-white px-3 text-sm"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              >
                {[7, 30, 90, 180, 365].map((d) => (
                  <option key={d} value={d}>{d} days</option>
                ))}
              </select>
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium">What it may do</legend>
            {MCP_SCOPES.map((s) => (
              <label key={s} className="flex cursor-pointer items-start gap-3 rounded-md border p-3 hover:bg-muted/50">
                <Checkbox
                  checked={scopes.includes(s)}
                  onCheckedChange={(on) => setScopes((cur) => (on ? [...new Set([...cur, s])] : cur.filter((x) => x !== s)))}
                  className="mt-0.5"
                />
                <span className="text-sm">
                  <span className="font-medium">{SCOPE_INFO[s].label}</span>
                  {SCOPE_INFO[s].sensitive && <Badge variant="destructive" className="ml-2">Sensitive</Badge>}
                  <span className="block text-muted-foreground">{SCOPE_INFO[s].description}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <Button onClick={create} disabled={busy || scopes.length === 0}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Create token
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Tokens and connections</CardTitle>
          <CardDescription>A token also stops working if the super-admin who created it loses that role.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Permissions</TableHead>
                <TableHead>Created by</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead>Status</TableHead>
                <TableHead><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.tokens.length === 0 && (
                <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground">No tokens yet.</TableCell></TableRow>
              )}
              {data?.tokens.map((t) => {
                const status = tokenStatus(t);
                return (
                  <TableRow key={t.id}>
                    <TableCell>
                      <div className="font-medium">{t.name}</div>
                      <div className="text-xs text-muted-foreground">{t.source === 'oauth' ? 'Connector sign-in' : `${t.hint}…`}</div>
                    </TableCell>
                    <TableCell className="text-xs">{t.scopes.map((s) => SCOPE_INFO[s]?.label || s).join(', ')}</TableCell>
                    <TableCell className="text-xs">{t.createdBy}</TableCell>
                    <TableCell className="text-xs">{when(t.expiresAt)}</TableCell>
                    <TableCell className="text-xs">{when(t.lastUsedAt)}</TableCell>
                    <TableCell><Badge variant={status.tone}>{status.label}</Badge></TableCell>
                    <TableCell>
                      {status.label === 'Active' && (
                        <Button size="sm" variant="outline" onClick={() => revoke(t.id, t.name)}>Revoke</Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Changes made through the MCP</CardTitle>
          <CardDescription>Each one can be undone by asking Claude to revert it by its id.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow><TableHead>When</TableHead><TableHead>Change</TableHead><TableHead>By</TableHead><TableHead>Id</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {data?.changes.length === 0 && <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">No changes yet.</TableCell></TableRow>}
              {data?.changes.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="whitespace-nowrap text-xs">{when(c.at)}</TableCell>
                  <TableCell className="text-sm">{c.summary}{c.revertedAt && <Badge variant="secondary" className="ml-2">Undone</Badge>}</TableCell>
                  <TableCell className="text-xs">{c.actor}</TableCell>
                  <TableCell className="font-mono text-xs">{c.id}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Audit log</CardTitle>
          <CardDescription>Every MCP call, including previews, refusals and failed sign-ins (latest 100).</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow><TableHead>When</TableHead><TableHead>Token</TableHead><TableHead>Tool</TableHead><TableHead>Type</TableHead><TableHead>Result</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {data?.audit.length === 0 && <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground">No calls yet.</TableCell></TableRow>}
              {data?.audit.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="whitespace-nowrap text-xs">{when(a.at)}</TableCell>
                  <TableCell className="text-xs">{a.tokenName || '—'}</TableCell>
                  <TableCell className="font-mono text-xs">{a.tool}</TableCell>
                  <TableCell className="text-xs">{a.mode}</TableCell>
                  <TableCell className="text-xs">
                    <Badge variant={a.ok ? 'secondary' : 'destructive'}>{a.ok ? 'OK' : 'Refused/failed'}</Badge>
                    {a.message && <span className="ml-2 text-muted-foreground">{a.message.slice(0, 140)}</span>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
