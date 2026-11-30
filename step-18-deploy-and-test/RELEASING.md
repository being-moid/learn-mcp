# Environments and releases (step 18)

## The three environments

| | dev | staging | production |
| --- | --- | --- | --- |
| Runs | `npm run dev` on your machine (wrangler dev) | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| URL | http://localhost:8787/mcp | https://learn-mcp-step-18-staging.stockroom-mms.workers.dev/mcp | https://learn-mcp-step-18.stockroom-mms.workers.dev/mcp |
| Deployed by | nobody (local) | the pipeline, on every merge into `dev` | the pipeline, on every merge into `prod`, after a reviewer approves |
| Auth database (D1) | local D1 (Miniflare) | `learn-mcp-auth-step-18-staging` | `learn-mcp-auth-step-10` (shared with steps 10 to 17) |
| Neon branch | `step-08-dev` (local connection string) | `step-09`, through Hyperdrive `learn-mcp-step-09-app` / `-projector` | `step-08`, through Hyperdrive `learn-mcp-step-08-app` / `-projector` / `-enterprise-app` |
| KV (company settings) | local | `learn-mcp-step-18-staging-tenant-cache` | `learn-mcp-step-18-tenant-cache` |
| Queues | local | `learn-mcp-step-18-staging-order-imports`, `-events` (+ DLQs) | `learn-mcp-step-18-order-imports`, `-events` (+ DLQs) |
| Workflow | local | `learn-mcp-step-18-staging-sales-report` | `learn-mcp-step-18-sales-report` |
| Durable Objects | local | the staging Worker's own namespaces | the production Worker's own namespaces |
| Better Auth secret | local Secrets Store | `BETTER_AUTH_SECRET_STEP_18_STAGING` | `BETTER_AUTH_SECRET_STEP_04` |
| Email | logged | logged (never sent) | sent through Resend |

**No tenant data or settings are shared between staging and production.**
Each has its own D1 (accounts, companies, roles), KV, queues, Workflow
runs, Durable Objects and Neon branch. A company created on staging doesn't
exist in production, and the other way round. Two notes:

- Neon's `step-09` branch was copied from `step-08` before step 09. It still
  holds the seed companies' sales rows from then. Those companies have no
  members in staging's D1, so no staging user can reach them, and row-level
  security would refuse them anyway.
- The free plans allow 10 Neon branches and 10 Hyperdrive configs, and all
  are in use. Staging therefore has no dedicated enterprise database: its
  `HYPERDRIVE_ENTERPRISE` binding is its shared config, and no staging
  company is put on the enterprise tier.

**Custom domain:** not set up. A Workers custom domain needs the domain's DNS
zone on Cloudflare, and `moidshams.dev` is served by Vercel DNS. To add one,
move the zone (or a subdomain zone) to Cloudflare. Then add
`"routes": [{ "pattern": "mcp.example.com", "custom_domain": true }]` to the
top level (production), or under `env.staging` for staging. Then change
`PUBLIC_URL`. Better Auth uses the request's own origin as the issuer, so
connectors must be re-added at the new address.

**Secrets:** none are in git. They live in the Cloudflare Secrets Store (the
auth secret per environment, the Resend key), in the Hyperdrive configs (the
Neon role passwords), and in GitHub environments for CI (Cloudflare API
token, account ID, Anthropic API key). `.dev.vars.example` holds placeholders
only.

## Commands

```bash
npm run dev                    # dev, locally
npm run deploy:staging         # staging: the pipeline runs this; don't deploy staging by hand
npm run deploy:production      # production by hand (emergencies only: the pipeline is the normal path)
npm run db:migrate:d1:staging  # staging's D1 migrations (the pipeline runs this)
npm run versions:production    # recent deployments and their versions
npm run rollback:production    # roll back to the previous version (asks which)
npm run db:migrate:all -- --branch step-09   # staging's Neon migrations
npm run db:migrate:all -- --branch step-08   # production's Neon migrations
```

## The pipeline (`.github/workflows/step-18-pipeline.yml`)

1. **Every push and pull request** type-checks the step and runs every
   Workers-runtime test. That includes the cross-tenant suite, the security
   suite and the eval-set checks.
2. **Merge into `dev`** deploys staging. It then runs the full end-to-end
   suite against it: two companies, drafts, settings, an import through the
   queue, a report Workflow, invitations, removal, and isolation at each
   step. After that comes the **eval gate**: the 30 tool-selection prompts
   go through the Claude API's MCP connector against staging, and the run
   fails if the pass rate is below `evals/tool-selection/baseline.json`.
3. **Merge into `prod`** waits for a reviewer to approve the `production`
   environment. Then:
   - It checks that this exact commit passed staging.
   - It migrates D1 and uploads the new version.
   - It sends the new version **10%** of traffic and smoke-tests it, with
     requests pinned to that version by the `Cloudflare-Workers-Version-Overrides`
     header.
   - It goes to **100%** and smoke-tests again.
   - If anything fails, the previous version goes back to 100%.

## Release checklist

Before:

- [ ] Version: bump `version` in `package.json` (semver; a tool rename or a
      removed tool is a major change for clients' saved workflows).
- [ ] Changelog: add an entry to `CHANGELOG.md` covering what changed for
      users, tools added, renamed or removed, migrations, and anything clients
      must re-authorize.
- [ ] Migrations are backward compatible (add first, remove in a later
      release), because a rollback restores code, not databases.
- [ ] Neon migrations applied to staging (`--branch step-09`) before the
      merge into dev, and to production (`--branch step-08`) before the merge
      into prod.
- [ ] A pull request into `dev`, reviewed; after the merge, the staging job
      is green: end-to-end suite, isolation and eval gate.
- [ ] The cross-client test plan (`TEST-PLAN.md`) run against staging for
      anything user-visible (new tool, widget or description).

Release:

- [ ] A pull request `dev` -> `prod`; merge it, then approve the production
      environment in Actions.
- [ ] Watch the canary step and the 10% smoke check.

After (first 30 minutes; see `OBSERVABILITY.md`):

- [ ] **Metrics:** the error rate and CPU time didn't step up at the release
      time.
- [ ] **Logs:** `event = tool_call AND outcome = failed`, grouped by tool. It
      should be about zero. A new `errorType` such as `postgres:42501` means a
      migration wasn't run.
- [ ] **Logs:** `tool_call` count by `tool` against the day before. A tool
      that drops to zero after a description change means the model stopped
      choosing it.
- [ ] **Traces:** open one slow `tool create_order` trace and compare its
      `neon transaction` span with before.
- [ ] **Queues:** the backlog drains and the DLQs stay empty.
- [ ] One manual call in claude.ai and one in ChatGPT.

Rollback, when any of these looks wrong:

```bash
npm run versions:production                                   # find the previous version ID
npx wrangler rollback <previous-version-id> --message "why"   # 100% back on it, in seconds
```

Then open a revert PR into `prod`, so the branch matches what runs. A
rollback doesn't undo D1 or Neon migrations.

### Practice rollback

Run against production with these commands. The result is recorded in NOTES.md.

```bash
npm run versions:production
npx wrangler rollback <previous-version-id> --message "Practice rollback"
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://learn-mcp-step-18.stockroom-mms.workers.dev/mcp   # 401: up, asks for sign-in
npx wrangler rollback <the-version-before-the-practice> --message "Back to current after practice"
```

Done on 2026-12-01, against `learn-mcp-step-18`:

| When | Version at 100% | `/mcp` answered |
| --- | --- | --- |
| Deployed v1 | `1aa1fdc9` | 401 (up) |
| Deployed v2 ("Practice: second version") | `1fa21e88` | 401 |
| `wrangler rollback 1aa1fdc9` ("Practice rollback") | `1aa1fdc9` within seconds | 401 |
| `wrangler rollback 1fa21e88` ("Back to current after practice") | `1fa21e88` | 401 |
