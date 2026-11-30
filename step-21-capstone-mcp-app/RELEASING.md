# Environments and releases (step 21)

## Environments

| | dev | staging | production |
| --- | --- | --- | --- |
| Runs | `npm run dev` (wrangler dev) | `learn-mcp-step-21-staging`, deployed by the pipeline only | `learn-mcp-step-21` |
| URL | http://localhost:8787/mcp | https://learn-mcp-step-21-staging.stockroom-mms.workers.dev/mcp (after its first pipeline run) | https://learn-mcp-step-21.stockroom-mms.workers.dev/mcp |
| Sign-in (D1) | local | `learn-mcp-auth-step-21-staging` | `learn-mcp-auth-step-21` |
| Inventory (Neon project `stockroom-inventory`) | branch `dev` | branch `staging` (connected: `NEON_APP_URL` on the staging Worker) | branch `main` |
| Auth secret | local store | `BETTER_AUTH_SECRET_STEP_21_STAGING` | `BETTER_AUTH_SECRET_STEP_21` |
| Email | logged | logged | Resend (invitations only) |

Nothing is shared between staging and production: each has its own D1, KV,
Durable Objects, Workflow, auth secret and Neon branch. Staging's D1 took
the slot freed by deleting step 04's staging database (empty, with the
owner's approval on 2026-12-01).

## The pipeline

`.github/workflows/step-21-pipeline.yml`:

- **Every push and pull request:** the type-check and every Workers-runtime test.
- **Merge into `dev`:** migrates staging's D1, deploys staging, runs the end-to-end suite (`e2e/full.e2e.ts`: two companies, isolation, Staff/Manager rules, an order through the Workflow to delivery, a confirmed cancel), then the eval gate (`e2e/eval-gate.ts`, Anthropic key as a staging secret), then cleans up.
- **Merge into `prod`:** waits for an approval and checks that the commit passed staging. Then it migrates D1, sends the new version 10% of traffic with a smoke check pinned to it (`e2e/smoke.e2e.ts`), then goes to 100% and checks again. Any failure rolls back.

The production smoke check was run by hand on 2026-12-01 against the live Worker: 2 of 2 passed (sign-up, OAuth, roles, tools, a read from Neon `main`), and the cleanup left nothing behind.

## Release checklist

**Before:**

- [ ] `version` bumped in `package.json`; `CHANGELOG.md` says what changed for staff and managers (new or renamed tools, screens, anything to re-authorize).
- [ ] Migrations are backward compatible (add first, remove later). Run `node db/migrate.ts --branch staging`, then `--branch main` before the deploy.
- [ ] `npm test`, the type-check, and `npm run test:db` (branch `dev`) all pass.
- [ ] The eval set run against the server (`npm run evals`) is at or above `evals/baseline.json`.
- [ ] For anything user-visible, the manual pass in `evals/results/manual.md` is done in claude.ai and ChatGPT.

**Release:** merge `dev` into `prod` and approve the production environment. By hand (emergencies only): `npx wrangler d1 migrations apply AUTH_DB --remote`, then `npm run deploy:production`. Never deploy staging by hand: only the pipeline does.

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
