# Security: threat model and hardening (steps 16 and 20)

The Stockroom sales server holds companies' business data, acts for
signed-in people, runs background work (queues, a Workflow, tasks, events)
and shows widgets in the chat. This is what it protects, from whom, and how
each risk is handled and proved.

## Assets

| Asset | Where |
| --- | --- |
| Companies' sales, customers, imports, reports, events | Neon (shared database with RLS, a dedicated one for the enterprise tier) |
| Accounts, sessions, OAuth clients and tokens, signing keys | D1 (auth only) |
| Drafts, rate counters, webhook subscriptions (with clients' signing secrets) | Each user's `UserState` Durable Object |
| Company settings cache | Workers KV (`org:<orgId>:settings`) |
| Secrets: Better Auth secret, Resend key, Neon role passwords | Cloudflare Secrets Store; Hyperdrive configs hold the role passwords |
| The power to act: record orders, change roles, remove people, replace policies, publish reports | The tools |

## Attackers

1. **Another company's user**, signed in properly, trying to reach our company's data (guessed IDs, injected company names, shared caches).
2. **A demoted or removed member** whose token, background job, task or subscription outlives their right.
3. **Text in the data**: a customer name, CSV row, policy line or event payload written to steer the model (prompt injection).
4. **A token thief or a lookalike server**: a token issued for another server, replayed here; or our token sent somewhere else.
5. **A malicious or buggy client**: oversized input, malformed arguments, replayed confirmations, floods of calls.
6. **Anyone reading logs or results** that might contain secrets or personal data.

## Entry points

`/mcp` (tools, resources, widgets, skills, tasks, events), the OAuth and sign-in
pages, the invitation pages, the queue consumers (imports, events), the report
Workflow, the outbox relay, and outbound webhook POSTs.

## Top risks, ranked, with the fix and the test that proves it

| # | Risk | Fix | Proved by |
| --- | --- | --- | --- |
| 1 | **Cross-company data access**: a guessed order, import, report or task ID; a company named in an argument; a cache shared between companies | The company comes only from the verified token; no tool takes a company or user ID; every query runs in `forTenant` with forced RLS, as a role without BYPASSRLS; IDs are looked up as the caller's company, so another's reads "not found" exactly like a made-up one; cache keys start `org:<orgId>:`; caller-specific results are `cacheScope: "private"` | `test/tenancy/cross-tenant.test.ts`, `test-db/data-matrix.db.ts`, `test-db/tenancy.db.ts`, and the cross-company tests in `imports`, `reports`, `tasks`, `events` and `skills` |
| 2 | **Stale authority**: a removed or demoted user's token, import, report approval, task answer or webhook subscription keeps working | Membership and role are re-read from D1 on every request; every background step re-checks the acting user right before it acts (import batches, report publish, task confirmation, webhook delivery); work with no person behind it (the outbox relay) runs as its own role (`stockroom_projector`) with only the read models | `test/integration/auth/mcp-access.test.ts` (removed member, next call 403), `tenancy/roles-and-permissions` (demotion, next call), `imports.test.ts` (removed mid-import), `reports.test.ts` (approver demoted before publish), `tasks.test.ts` (removed while waiting), `events.test.ts` (removed subscriber terminated) |
| 3 | **Destructive actions taken on the model's say-so** (including through injected text) | `clear_draft`, `remove_member`, `assign_member_role` and `add_policy_document` ask the user first: an `input_required` form-mode elicitation asking them to type a named word, or, for clients without elicitation, a two-call fallback with a confirmation token. The confirmation is sealed (HMAC-SHA256, key derived with HKDF from the auth secret) and bound to company, user, tool, a hash of the arguments and a 10-minute expiry; a missing, changed, expired, other-user or other-action confirmation is refused. Forms never ask for passwords, tokens or payment details | `test/security/security.test.ts` (form, wrong word, changed arguments, replay by another company, decline, tampering, expiry, fallback) |
| 4 | **Prompt injection through data** | The server never acts on text it reads; tools that return company-typed text (names, imported rows, policies, events) add a line marking it as data and `_meta["io.stockroom/untrusted-data"]`; skills quote company text inside fences as data; widgets render with React, which escapes text; destructive actions need the user (risk 3) | `security.test.ts` ("an instruction hidden in imported data..."), `skills.test.ts` (playbook text can't close its fence) |
| 5 | **Tokens for another server, or our tokens passed on** | `requireMcpAuth` checks signature, issuer, audience (this server's `/mcp`) and expiry; a token from step 05 or any other server is refused; the server never forwards a user's token: Neon is reached as its own roles, Resend with its own key, webhooks are signed with the client's own secret | `test/integration/auth/mcp-access.test.ts` (foreign token, other audience, no token) |
| 6 | **Over-powerful tools and roles** | Each tool declares the one permission it needs, checked against the current role on every call (`sales:read`, `sales:write`, `members:*`, `roles:manage`, `settings:manage`, `policies:manage`, `playbook:manage`); Members can't change settings, roles, policies or the playbook; the database role can't change the schema, delete sales rows or truncate | `roles-and-permissions`, `cross-tenant` (member refused), `data-matrix` (connector can't create tables, delete or read read models) |
| 7 | **Malformed or oversized input** | Every tool input is a strict zod schema (lengths, ranges, enums, formats); CSV up to 100,000 characters and 1,000 rows; order lines 1 to 20; document rules up to 50; cursors and IDs checked; webhook URLs must be public HTTPS (no IPs, localhost, internal names, credentials) and redirects aren't followed | `security.test.ts` (input validation), `events.test.ts` (unsafe URLs, weak secrets), `imports.test.ts` (header and size) |
| 8 | **Secrets or personal data in logs and results** | Secrets live in the Secrets Store and Hyperdrive, never in code, config or git; Postgres errors are logged by code and constraint only (their detail can quote row values); the audit log records tool, company, user, outcome and duration, never arguments or results; tokens and secrets never appear in tool results | `security.test.ts` (no secret or token in logs or results; audit lines without arguments) |
| 9 | **Abuse that runs up cost** | Per-user sliding-window limits in the user's Durable Object: 20 write calls and 120 calls of any tool a minute; import and report sizes capped; Workers AI only on search | `drafts.test.ts` (write limit), `security.test.ts` (read limit) |
| 10 | **Billing tricks** (step 20): a Member upgrading the company, a webhook (forged, replayed, late, or naming another company) changing a plan, racing past a limit, or work finishing after a cancellation | Upgrades for built-in Owners and Admins only, Checkout sessions created on the server and recorded against the company; the webhook's signature checked first, and its role can only call two functions that find the company from the stored session or subscription (never metadata), store each event ID once and ignore older events; usage counted one at a time in the company's own Durable Object (org:<orgId>); queued imports and reports re-check the current plan; payment only on Stripe's page | `test/billing/billing.test.ts` (the ATTACK tests), `test-db/billing.db.ts` (roles, row-level security, the functions) |

## Secrets and how to rotate them

| Secret | Kept in | Rotate |
| --- | --- | --- |
| Better Auth secret (`BETTER_AUTH_SECRET_STEP_04`) | Secrets Store | New value in the Secrets Store. It encrypts signing keys and OAuth secrets, so existing sessions and clients must reconnect; the confirmation key (HKDF from it) rotates with it. |
| Resend API key | Secrets Store | Create a new key in Resend, update the Secrets Store value, revoke the old one. |
| Neon role passwords (`stockroom_app`, `stockroom_projector`) | Hyperdrive configs only | `npm run db:connect-hyperdrive -- --branch step-08` sets new random passwords and updates the configs in one run; nobody ever sees them. |
| Stripe secret key (`STRIPE_SECRET_KEY`, test mode) | Wrangler secret | Roll it in the Stripe dashboard, then `npx wrangler secret put STRIPE_SECRET_KEY` (or re-run `db/stripe-setup.ts`). |
| Stripe webhook signing secret (`STRIPE_WEBHOOK_SECRET`) | Wrangler secret | Roll it on the endpoint in the Stripe dashboard, then `npx wrangler secret put STRIPE_WEBHOOK_SECRET`. |
| Webhook signing secrets | Each subscriber's `UserState` | Supplied by the client; it rotates by subscribing again with a new `whsec_` value. |

## What isn't covered here

- **Push delivery of events** and **webhook endpoint verification challenges** aren't implemented (step 15).
- **Confirmation key as a separate Wrangler secret**: the README suggests one; this server derives it from the auth secret with HKDF under its own label instead, so there's one secret less to lose and it rotates with the auth secret.
- **OAuth scopes**: authorization is by role permissions per tool, re-read on every call, rather than by scopes in the token.
