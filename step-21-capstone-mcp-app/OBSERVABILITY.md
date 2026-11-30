# Observability: where to look when something breaks (step 21)

Everything is in the Cloudflare dashboard, under **Workers & Pages >
learn-mcp-step-21**. It's turned on in `wrangler.jsonc` (`observability`):
Workers Logs with invocation logs, and traces, both sampled at 100%. The
structured logs and spans come from `src/infrastructure/observability/telemetry.ts`,
as in step 17.

## What's recorded

**Logs:** one JSON line per tool call (`event: "tool_call"`, which is also the audit log), with these fields:

| Field | Holds |
| --- | --- |
| `requestId` | the request's `cf-ray` |
| `tool` | the tool called |
| `kind` | read or write |
| `org`, `user` | the company and person, as opaque IDs |
| `outcome` | `ok`, `ask`, `declined`, `refused`, `forbidden`, `rate_limited`, `tool_error` or `failed` |
| `errorType` | `permission`, `not_found`, `guardrail`, `confirmation_invalid`, `rate_limit`, `postgres:<SQLSTATE>` or `internal` |
| `durationMs` | how long the call took |

There's also a `tool_error` line, with the internal cause, for failures. No
line ever holds arguments, results, supplier emails, names or tokens.
`test/observability/logs.test.ts` and `test/security/security.test.ts` check
that.

**Spans:** one per tool call (`tool <name>`), each Neon transaction (`neon transaction`, `stockroom.org`), and each Workflow call (`workflow create|approval|rejection|delivery|cancellation purchase-order`, `workflow.instance_id` = `<orgId>-<PO number>`).

**The purchase-order Workflow:** **Workflows > learn-mcp-step-21-purchase-order** lists every order's run, its steps (waits, reminders, sending) and their status.

## Where to look, by symptom

| Symptom | Look at |
| --- | --- |
| "A service is unavailable" from a tool | Logs: `event = tool_call AND outcome = failed`, then the `tool_error` line with the same `requestId`. `08006` or `57P01`: Neon dropped the connection or restarted; the Worker connects directly, so look at Neon's monitoring page. `28P01`: the `stockroom_app` password changed, so run `node db/connect.ts --branch main` again. `42501`: a missing grant (a migration not run on `main`). |
| Every tool fails with "NEON_APP_URL isn't set" | The secret is missing on this Worker: run `node db/connect.ts --branch main`. |
| An order stays `submitted` | Workflows: the run `<orgId>-PO-…`. It should show the approval waits and reminders. No run means `create` failed: look for `workflow create` errors in the trace. |
| An approved order never becomes `sent` | The run's "send to the supplier" step. A cancellation with "can no longer approve orders" means the approver lost the role before sending (by design). |
| Stock looks wrong | `get_product` shows the last 10 movements with who and why; stock on hand is their sum. The `po_activity` table in Neon gives the order history. |
| One company says it's slow | Logs: `org = <orgId>`, p95 of `durationMs` by tool; then open a slow trace and compare `neon transaction` with the whole call. A direct Neon connection costs a TLS handshake per call, which Hyperdrive would remove. |
| The model stopped choosing a tool | Count `tool_call` by `tool` per day; run `npm run evals` against the server. |

## From the command line

```bash
npx wrangler tail learn-mcp-step-21 --format json
```
