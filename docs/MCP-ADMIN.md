# Portal admin MCP

A remote [MCP](https://modelcontextprotocol.io) server that lets Claude (or any MCP client) change the portal's forms, regions, staff accounts and settings without a code deploy.

- Endpoint: `https://<portal>/api/mcp` (Streamable HTTP, stateless, JSON responses)
- Code: `src/lib/mcp/`, `src/app/api/mcp/`, `src/app/admin/mcp/`, `src/app/.well-known/`
- Admin page: **Admin → MCP access** (`/admin/mcp`, super-admins only)

## The PHI boundary

Whatever a tool returns goes to an AI model, so **no tool returns patient-level data**:

- Never returned: `patients`, `patient_interactions`, `patient_documents`, `patient_audit_log`, `patient_form_requests`, every form response (`surveys/*/submissions`, `heldSubmissions`, legacy `feedback`), YEP participant/mentor/message/meeting records, `emailLogs`, `program_reports` (list in `src/lib/mcp/phi.ts`).
- `src/lib/mcp/stats.ts` is the only module that reads those collections. It reads only the fields it counts (`select`) and returns counts, with 1–4 shown as `<5`. A unit test fails if any other MCP file names one of those collections.
- Settings that decide **where patient data is sent** (form email recipients, regional contacts, webhooks) are not editable by `form_update`; they need the separate `routing:write` permission, new recipients must be on `MCP_ALLOWED_EMAIL_DOMAINS`, and webhooks may only point at `MCP_ALLOWED_WEBHOOK_HOSTS` (none by default, so the MCP can only turn webhooks off).
- Giving someone an admin role, or pages/forms/regions that show patient data, is limited to approved email domains.
- The MCP cannot create, edit or delete patient records.

## Permissions (scopes)

| Scope | What it allows |
|---|---|
| `read` | Forms, regions, users, settings, aggregate statistics, audit log, change history, undo of changes it could make |
| `forms:write` | Create, edit, duplicate, delete forms (not routing) |
| `regions:write` | Region list, city → region map, region access policy |
| `users:write` *(sensitive)* | Invite, change role/access, disable, delete accounts |
| `settings:write` | Navigation and profile page settings |
| `routing:write` *(sensitive)* | Email recipients, regional contacts, webhooks |

## How a change happens

1. A write tool called without `confirm` returns a **preview**: a field-by-field diff, warnings, and a confirmation code valid for 15 minutes.
2. Calling it again with the same inputs plus `confirm` rebuilds the change from the current data. If anything changed since the preview, the code no longer matches and a fresh preview is returned instead. Writes run in a Firestore transaction that re-checks each document.
3. The before/after of every change is stored in `mcp_changes`; `change_revert` undoes it (refused if the data has been edited since).
4. Every call (reads, previews, applies, refusals, failed sign-ins) is written to `mcp_audit_log`.

## Creating accounts

`user_invite` creates the login, sets the role and page/form/region access, and (by default) has the portal email the person a one-time **set-password link** using the existing `SMTP_*` settings. The link is never returned to the MCP client, because it is a credential. `user_send_password_link` re-sends it. Admin and super-admin roles, and pages that show patient data, can only be given to approved email domains.

## Access

- **claude.ai connector:** Settings → Connectors → Add custom connector → paste the endpoint. claude.ai registers itself (OAuth dynamic client registration) and sends you to `/admin/mcp/authorize`, where a signed-in super-admin ticks the permissions and lifetime, then approves. The connector gets an ordinary MCP token.
- **Claude Code / scripts:** create a token on Admin → MCP access and send `Authorization: Bearer <token>`, e.g. `claude mcp add --transport http scago-portal https://<portal>/api/mcp --header "Authorization: Bearer <token>"`.
- Tokens are stored hashed, expire (7–365 days), can be revoked on the admin page, and stop working if the super-admin who created them is disabled or loses the role.
- Rate limit: 60 calls per token per minute.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `MCP_ENABLED` | off | Kill switch. Must be `true` for the endpoint, OAuth and consent page to work. |
| `MCP_ALLOWED_EMAIL_DOMAINS` | `sicklecellanemia.ca` | Comma-separated domains allowed for recipients, regional contacts and admin access. |
| `MCP_ALLOWED_WEBHOOK_HOSTS` | *(none)* | Comma-separated hosts a webhook may point at. |
| `MCP_SIGNING_SECRET` | derived from the Firebase key | Signs confirmation codes. |
| `MCP_PUBLIC_URL` | Netlify `URL` | Public origin used in OAuth metadata. |

## Going live

1. Merge and deploy.
2. Paste `docs/firestore.rules` into the Firebase console (adds server-only rules for the `mcp_*` collections).
3. Set `MCP_ENABLED=true` on Netlify and redeploy.
4. Add the connector in claude.ai (or create a token for Claude Code).

## Tools

Read: `whoami`, `portal_overview`, `forms_list`, `form_get`, `form_validate`, `form_routing_get`, `regions_get`, `users_list`, `user_get`, `settings_get`, `stats_submissions`, `stats_patients`, `stats_yep`, `audit_log`, `changes_list`.

Write (preview → confirm): `form_create`, `form_update`, `form_delete`, `regions_set`, `region_mappings_update`, `region_access_policy_set`, `user_invite`, `user_send_password_link`, `user_set_role`, `user_set_access`, `user_set_disabled`, `user_delete`, `settings_update`, `form_update_routing`, `global_webhook_update`, `change_revert`.
