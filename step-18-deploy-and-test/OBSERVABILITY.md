# Observability: where to look when something breaks (step 17)

Everything lives in the Cloudflare dashboard, under **Workers & Pages >
learn-mcp-step-18**. Turned on in `wrangler.jsonc` (`observability`): Workers
Logs with invocation logs, and traces, both sampled at 100%.

## What we record

### Structured logs (Workers Logs)

Every line we write is one JSON object (`src/infrastructure/observability/telemetry.ts`).
Workers Logs indexes each field, so you can filter and group by them in the
**Observability > Logs** query builder.

| `event` | When | Fields |
| --- | --- | --- |
| `tool_call` | every MCP tool call, once | `requestId`, `tool`, `kind` (read/write), `org`, `user`, `tier`, `outcome`, `errorType`, `durationMs` (also `audit: "tool"`: it is the audit log from step 16) |
| `tool_error` | a call failed for an internal reason | `requestId`, `tool`, `org`, `error` (`postgres` with `code` and `constraint`, or the error's class and a short message) |
| `import_queue` | the import consumer dropped, retried or refused a message | `importQueue`, `reason` / `error`, `importId`, `requestId` |
| `events_queue` | the events consumer dropped or retried a message | `events`, `error` |
| `outbox_relay` | the relay delivered or failed outbox entries (step 10's Worker only) | `trigger`, `results` / `error` |

`outcome` is one of `ok`, `ask` (asked the user to confirm), `declined`,
`refused`, `forbidden`, `rate_limited`, `tool_error` or `failed`.
`errorType` is `null` on success. Otherwise it is one of these:

- The caller's to fix, logged at `warn`: `permission`, `not_found`,
  `guardrail`, `confirmation_invalid`, `rate_limit` or `tool_error`.
- Ours to fix, logged at `error`: `postgres:<SQLSTATE>` (for example
  `postgres:57P01` when Neon restarted) or `internal`.

**Never logged:** tool arguments, results, emails, names, row values, tokens
or secrets. `org` and `user` are opaque IDs. `test/observability/logs.test.ts`
and `test/security/security.test.ts` fail if a customer name, email or token
shows up in a log line.

Cloudflare also adds one **invocation log** per request (method, path,
status, CPU and wall time, outcome). The `cf-ray` on it is our `requestId`,
so you can go from a tool call to its request and back.

### Traces

Workers traces record every request with each binding call (D1, KV, Durable
Object, Queue, Workflow, Hyperdrive) and every subrequest (Resend, Workers AI,
webhooks). We add custom spans around our own units of work:

| Span | Attributes |
| --- | --- |
| `tool <name>` | `mcp.tool.name`, `mcp.tool.outcome`, `mcp.tool.error_type`, `stockroom.org`, `stockroom.tier` |
| `neon transaction` | `db.system`, `db.role` (`stockroom_app`), `stockroom.org` |
| `neon projector transaction` | `db.role` (`stockroom_projector`), `db.statements` |
| `queue send order-imports` / `queue send events` | `messaging.batch.message_count`, `stockroom.org`, `stockroom.event` |
| `workflow <create/status/approve/confirm/terminate> sales-report` | `workflow.instance_id` (the report ID) |

So a `create_order` trace reads: `POST /mcp` > D1 (membership re-check) >
Durable Object (rate limit) > `tool create_order` > `neon transaction` >
`queue send events`.

### Metrics

**Workers & Pages > learn-mcp-step-18 > Metrics** shows requests, errors,
CPU time and wall time per minute. **Queues** shows backlog, retries and
dead-lettered messages per queue. **Workflows > learn-mcp-step-18-sales-report**
lists every run with its steps and status. **Hyperdrive** shows query counts
and connection latency per config.

## Where to look, by symptom

| Symptom | Look at |
| --- | --- |
| "The assistant said a service is unavailable" | Logs: `event = "tool_call" AND outcome = "failed"`, then the `tool_error` line with the same `requestId` for the Postgres code. `57P01`/`08006`: Neon restarted or dropped the connection. `42501`: a role is missing a grant (a migration not run on every tenant database). |
| One company says calls fail, others are fine | Logs: filter `org = <orgId>`, group by `errorType`. Lots of `permission`: their roles changed. `rate_limit`: one user is looping. |
| A tool got slow | Logs: `event = "tool_call"`, group by `tool`, look at p95 of `durationMs`. Then open a slow call's trace: is the time in `neon transaction` (query or Hyperdrive), the Durable Object, or Workers AI? |
| The model stopped using a tool | Not an error, so nothing fails. Logs: count `tool_call` by `tool` per day. A tool that drops to zero after a release means a description change. Run `npm run evals` to confirm. |
| An import is stuck in `running` | Queues: `learn-mcp-step-18-order-imports` backlog and retries; its DLQ for dead letters. Logs: `event = "import_queue"` with that `importId`. |
| A report never publishes | Workflows: the instance whose ID is the report ID. It is usually `waiting` on approval. A `refused` step's error says why (approver demoted, for example). |
| Webhooks not arriving | Logs: `event = "events_queue"`. Queues: the events DLQ. The subscriber gets a `terminated` notice if they left the company. |
| Sign-in or 401s | Invocation logs for `/mcp` with status 401/403, and the `/api/auth/*` paths. A 401 on every call after a deploy usually means a changed issuer or audience. |
| Emails not sent | Logs: `email` and `onboarding` error lines from `better-auth.ts`. Resend's dashboard for bounces. |

## Useful queries (Observability > Logs, query builder)

- Failures by tool: `event = tool_call`, `outcome = failed`, group by `tool`.
- Slowest tools: `event = tool_call`, visualize p95(`durationMs`) grouped by `tool`.
- Who did what, for a company (an audit question): `event = tool_call`,
  `org = <orgId>`, `kind = write`, then show `user`, `tool`, `outcome` and time.
- Everything about one request: `requestId = <cf-ray>`.

## From the command line

```bash
npx wrangler tail learn-mcp-step-18 --format json
```

This streams live logs, which helps while you reproduce a report.
