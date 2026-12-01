import { ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { enforceSuperAdminOrRedirect } from '@/lib/server-auth';
import { getClient, isAllowedRedirectUri } from '@/lib/mcp/oauth';
import { DEFAULT_SCOPES, MCP_SCOPES, SCOPE_INFO, parseScopes } from '@/lib/mcp/scopes';
import { mcpEnabled } from '@/lib/mcp/config';
import { approveMcpConnection, denyMcpConnection } from '../actions';

export const dynamic = 'force-dynamic';

type Search = Record<string, string | string[] | undefined>;

function Problem({ message }: { message: string }) {
  return (
    <div className="mx-auto max-w-lg p-8">
      <Card>
        <CardHeader>
          <CardTitle>Can&apos;t connect</CardTitle>
          <CardDescription>{message}</CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}

/** OAuth consent screen for adding the portal MCP as a connector. Super-admins only. */
export default async function AuthorizeMcpPage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await enforceSuperAdminOrRedirect();
  const q = await searchParams;
  const one = (k: string) => (Array.isArray(q[k]) ? (q[k] as string[])[0] : (q[k] as string | undefined)) || '';

  if (!mcpEnabled()) return <Problem message="The portal MCP is switched off (MCP_ENABLED)." />;
  if (one('response_type') !== 'code') return <Problem message="Unsupported request (response_type must be code)." />;
  if (one('code_challenge_method') !== 'S256' || !one('code_challenge')) return <Problem message="The app must use PKCE (S256)." />;
  const client = await getClient(one('client_id'));
  const redirectUri = one('redirect_uri');
  if (!client) return <Problem message="Unknown app. Start the connection again from the app." />;
  if (!client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri)) {
    return <Problem message="The app's return address doesn't match its registration." />;
  }

  const requested = parseScopes(one('scope'));
  const preset = requested.length ? requested : DEFAULT_SCOPES;
  const returnHost = new URL(redirectUri).host;

  return (
    <div className="mx-auto max-w-xl p-4 md:p-8">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ShieldCheck className="h-5 w-5" /> Connect {client.client_name} to the portal?</CardTitle>
          <CardDescription>
            Signed in as {session.email}. After you allow it, you&apos;ll return to <strong>{returnHost}</strong>. It will never see patient
            records or form responses, only counts. Every change it makes needs a confirmation, is logged, and can be undone.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={approveMcpConnection} className="space-y-4">
            {['client_id', 'redirect_uri', 'state', 'code_challenge'].map((k) => (
              <input key={k} type="hidden" name={k} value={one(k)} />
            ))}
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium">Allow it to</legend>
              {MCP_SCOPES.map((s) => (
                <label key={s} className="flex cursor-pointer items-start gap-3 rounded-md border p-3 hover:bg-muted/50">
                  <input type="checkbox" name="scope" value={s} defaultChecked={preset.includes(s)} className="mt-1 h-4 w-4" />
                  <span className="text-sm">
                    <span className="font-medium">{SCOPE_INFO[s].label}</span>
                    {SCOPE_INFO[s].sensitive && <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-800">Sensitive</span>}
                    <span className="block text-muted-foreground">{SCOPE_INFO[s].description}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <div className="space-y-1.5">
              <label htmlFor="days" className="text-sm font-medium">Connection lasts</label>
              <select id="days" name="days" defaultValue="30" className="h-10 w-full rounded-md border border-input bg-white px-3 text-sm">
                {[7, 30, 90, 180].map((d) => (
                  <option key={d} value={d}>{d} days</option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">You can revoke it any time in Admin → MCP access.</p>
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="submit" formAction={denyMcpConnection} variant="outline">Don&apos;t allow</Button>
              <Button type="submit">Allow</Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
