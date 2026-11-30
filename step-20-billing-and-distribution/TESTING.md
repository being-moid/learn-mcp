# Test plan (step 17)

The server has two kinds of correctness. The **code** must do the right thing,
and the **model** must pick the right tool from our descriptions. Tests cover
the first and evals cover the second. Logs and traces (see
[OBSERVABILITY.md](OBSERVABILITY.md)) cover whatever neither one predicted.

## What there is to test

| Part | What can break | Covered by |
| --- | --- | --- |
| 33 tools | input validation, permissions, results, errors | `test/integration/mcp/tools/*`, `security.test.ts`, `roles-and-permissions` |
| Resources and widgets (`ui://stockroom/*`) | the tool's widget link, the HTML served, the resource MIME type | `test/integration/mcp/widgets.test.ts` |
| Skills (`skills/list`, `skills/get`, `skill://`) | shared vs per-company skills, private caching, fencing | `test/integration/mcp/skills.test.ts` |
| UserState Durable Object | drafts, write and read rate limits, alarm cleanup | `drafts.test.ts`, `security.test.ts` |
| Queue consumers (imports, events) | idempotent redelivery, dead letters, user removed mid-import | `imports.test.ts`, `events.test.ts` |
| Sales-report Workflow | the run end to end, approval wait, approver demoted | `reports.test.ts` |
| MCP Tasks | `input_required`, cancel, removed while waiting, foreign task IDs | `tasks.test.ts` |
| MCP Events | poll cursors, signed webhooks, company isolation, duplicates | `events.test.ts` |
| Auth | discovery, token audience and expiry, sign-up, invitations, rate limits | `test/integration/auth/*`, `test/integration/tenancy/*` |
| Per-company isolation | another company's IDs, caches, skills, events, tasks | `test/tenancy/cross-tenant.test.ts`, the per-feature cross-company tests, `test-db/data-matrix.db.ts` |
| Row-level security in real Postgres | policies, `WITH CHECK`, role grants | `test-db/*.db.ts` (`npm run test:db`, Neon step-08-dev) |
| Search by meaning | found-in-top-three and correct abstentions vs the baseline | `test/evals/retrieval.test.ts` (CI), `npm run eval:retrieval` (real model) |
| Tool choice by the model | descriptions that stop the model picking a tool | `evals/tool-selection/` (`npm run evals`), plus a manual pass in each client |
| Logs | the fields we promise, and nothing we mustn't log | `test/observability/logs.test.ts`, `security.test.ts` |

## Three layers, and what each catches that the others don't

1. **Unit tests** (`test/unit/`) check one service or helper with fakes: role
   rules, tenant envelopes, sealing, outbox relay retries, email content. They
   are quick and pin down the exact rule that broke. They can't see wiring,
   bindings or the protocol.
2. **Integration tests over MCP** (`test/integration/`, `test/tenancy/`,
   `test/security/`) run in the Workers runtime through
   `@cloudflare/vitest-pool-workers`, with real local D1, KV, Durable
   Objects, Queues and Workflows. Every call is a real JSON-RPC request with
   a real OAuth access token, sent the way a client sends it. Each test
   signs in as two users in two companies where isolation matters, and
   proves one can't see the other's orders, imports, reports, tasks, events,
   skills or cache entries. They catch wiring, auth, protocol shape and
   isolation bugs. They use in-memory Neon stand-ins (`DATABASE_FOR_TESTS=memory`)
   and a deterministic embedder, so they can't catch SQL or RLS mistakes.
   Those are the job of the `test-db/` suite, which runs against a real Neon
   branch as the least-privilege role.
3. **Evals** (`evals/tool-selection/`) send 30 realistic requests from a
   sales manager and staff to a real model, with the deployed server
   attached through the Claude API's MCP connector. They check that the
   first tool called (and its key arguments, and so its widget) is the right
   one. Only evals catch a reworded description that makes the model stop
   using a tool. In CI, `test/evals/tool-selection.test.ts` checks that every
   expected tool, argument, enum value and widget still exists in
   `tools/list`, so a rename can't leave the eval set stale.

## Running them

```bash
npm test                       # unit, integration, isolation, security, the eval-set checks (CI)
npm run test:db                # real Postgres and RLS on Neon step-08-dev (needs a Neon login)
npm run eval:retrieval         # search quality with the real bge-m3 model
npm run evals -- --dry-run     # eval set vs the deployed server's tools/list (needs EVAL_MCP_TOKEN)
npm run evals                  # the 30 prompts through the Claude API (needs ANTHROPIC_API_KEY too)
```

CI (`.github/workflows/step-17-tests.yml`) runs the type-check and `npm test`
on every push and pull request that touches this step. That includes the
cross-tenant suite.

## The manual pass

Automated evals use one model and no client system prompt. Claude and
ChatGPT each add their own, so the same 30 prompts are also run by hand in
claude.ai, Claude Desktop and ChatGPT. Pass or fail per client is recorded in
`evals/tool-selection/results/manual.md`.
