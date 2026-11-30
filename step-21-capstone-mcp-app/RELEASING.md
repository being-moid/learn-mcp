# Environments and releases (step 21)

## Environments

| | dev | staging | production |
| --- | --- | --- | --- |
| Runs | `npm run dev` (wrangler dev) | `learn-mcp-step-21-staging` (planned, see below) | `learn-mcp-step-21` |
| URL | http://localhost:8787/mcp | – | https://learn-mcp-step-21.stockroom-mms.workers.dev/mcp |
| Sign-in (D1) | local | needs its own D1 | `learn-mcp-auth-step-21` |
| Inventory (Neon project `stockroom-inventory`) | branch `dev` | branch `staging` (created and migrated) | branch `main` |
| Auth secret | local store | its own, like step 18's | `BETTER_AUTH_SECRET_STEP_21` |
| Email | logged | logged | Resend (invitations only) |

**Staging is waiting on a D1 database.** The free plan's 10 are all in use.
The Neon `staging` branch already exists and is migrated. Once one D1 is
freed (deleted with the owner's say-so):

1. `npx wrangler d1 create learn-mcp-auth-step-21-staging`.
2. Add `env.staging` to `wrangler.jsonc`, as in step 18: its own D1, KV, Workflow name, auth secret, `EMAIL_DELIVERY=log`.
3. `node db/connect.ts --branch staging --env staging`.
4. Add the staging job to the pipeline (step 18's `step-18-pipeline.yml` is the template).

Until then, release to production straight from a reviewed merge, with the
same checklist.

## The pipeline

- **Now:** `.github/workflows/step-21-tests.yml` runs the type-check and every Workers-runtime test on each push and pull request touching the step. That covers the inventory tools, the purchase-order Workflow, the cross-tenant and security suites, and the eval set checked against `tools/list`.
- **With staging:** step 18's pattern. A merge into `dev` deploys staging and runs the eval gate (`npm run evals -- --gate`, Anthropic key as a staging secret). A merge into `prod` waits for an approval, rolls out at 10% with a pinned smoke check, then goes to 100%, rolling back on failure.

## Release checklist

**Before:**

- [ ] `version` bumped in `package.json`; `CHANGELOG.md` says what changed for staff and managers (new or renamed tools, screens, anything to re-authorize).
- [ ] Migrations are backward compatible (add first, remove later). Run `node db/migrate.ts --branch staging`, then `--branch main` before the deploy.
- [ ] `npm test`, the type-check, and `npm run test:db` (branch `dev`) all pass.
- [ ] The eval set run against the server (`npm run evals`) is at or above `evals/baseline.json`.
- [ ] For anything user-visible, the manual pass in `evals/results/manual.md` is done in claude.ai and ChatGPT.

**Release:** `npm run deploy` (D1 migrations first: `npx wrangler d1 migrations apply AUTH_DB --remote`).

**After (30 minutes, OBSERVABILITY.md):**

- [ ] `tool_call` failures by tool are about zero, with no new `errorType`.
- [ ] Purchase-order Workflow runs are progressing (Workflows page).
- [ ] One manual approval round trip in Claude: create, approve, see `sent`.

**Rollback:**

```bash
npx wrangler deployments list
npx wrangler rollback <previous-version-id> --message "why"
```

A rollback restores code, not the database. Workflow runs that are already
started keep their own code version.
