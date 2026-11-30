# Security: Stockroom Inventory's threat model (step 21)

Stockroom Inventory holds small companies' stock, suppliers and purchase
orders, acts for signed-in staff and managers, and commits a company to buy
when an order is approved. This is what it protects, from whom, and the test
that proves each fix.

## Assets

| Asset | Where |
| --- | --- |
| Products, stock movements, suppliers (with ordering emails), purchase orders, settings | Neon project `stockroom-inventory`, under forced row-level security |
| Accounts, sessions, OAuth clients and tokens, companies, roles | D1 `learn-mcp-auth-step-21` (auth only) |
| Purchase-order drafts, rate counters | each user's `UserState` Durable Object (`org:<orgId>:user:<userId>`) |
| Company settings cache | Workers KV (`org:<orgId>:settings`) |
| Secrets: the Better Auth secret (`BETTER_AUTH_SECRET_STEP_21`), the Resend key, the `stockroom_app` password inside `NEON_APP_URL` | Secrets Store, and a Wrangler secret |
| **The power to buy:** approving a purchase order; receiving stock; cancelling orders | the tools, and the purchase-order Workflow |

## Attackers

1. **Another company's user**, signed in properly, reaching for our company's stock, orders or suppliers (guessed PO numbers or SKUs, a company named in an argument).
2. **Our own Staff**, trying to approve purchases they're not allowed to; **a Manager** approving their own order.
3. **A removed or demoted person**, whose token, draft or pending approval outlives their right.
4. **Text in the data:** a supplier's terms, an order note or a product name written to steer the model (prompt injection).
5. **A token thief or lookalike server:** a token for another server replayed here, or ours sent elsewhere.
6. **A malicious or buggy client:** oversized input, malformed SKUs, replayed confirmations, floods of calls.
7. **Anyone reading logs or results.**

## Risks, ranked, with the fix and the test

| # | Risk | Fix | Proved by |
| --- | --- | --- | --- |
| 1 | **Cross-company access** | The company comes only from the verified token; no tool takes a company or user ID; every query runs in `forTenant` with forced RLS as `stockroom_app` (no BYPASSRLS), with `org_id = $1` in the SQL too; PO numbers and SKUs are looked up within the caller's company, so another's read "not found"; Durable Object and KV names start with the company | `test/tenancy/cross-tenant.test.ts` (products, suppliers, stock, purchase orders, drafts, ignored company arguments), `test-db/inventory.db.ts` (RLS on real Postgres: another company's rows refused on write, nothing visible without a company) |
| 2 | **Buying without authority** | Approval needs `purchasing:approve` (Owner and Manager only, never Staff); nobody approves their own order except the Owner; status moves are conditional (`UPDATE … WHERE status = ANY(from)`), so a double approval or a receipt of an unapproved order is refused | `test/security/security.test.ts` ("who may approve"), `test/integration/mcp/inventory.test.ts` (received once only), `test-db/inventory.db.ts` (conditional transitions) |
| 3 | **Stale authority** | Membership and role are re-read on every call; the Workflow re-checks the approver right before marking an order sent, and stops it if they lost the right; drafts are per user and per company | `test/integration/auth/mcp-access.test.ts` (removed member refused), `test/tenancy/cross-tenant.test.ts` (demotion, removal), `test/unit/application/services/purchase-order-job.test.ts` (demoted approver: not sent) |
| 4 | **Destructive actions on the model's say-so** | `cancel_purchase_order` and `clear_po_draft` ask the user to type a word (the PO number, CLEAR) through a form-mode elicitation, or the two-call fallback; the confirmation is HMAC-sealed (HKDF key from the auth secret) and bound to company, user, tool, arguments and a 10-minute expiry | `security.test.ts` (form, wrong word, replay for another order, by another company, decline, tampering, expiry, fallback) |
| 5 | **Prompt injection through supplier terms and order notes** | The server never acts on text it reads; results carrying company-typed text (products, suppliers, orders, notes) add a line marking it as data and `_meta["io.stockroom/untrusted-data"]`; screens render with React, which escapes text; cancelling needs a Manager and the user's confirmation | `security.test.ts` ("an instruction in a supplier's terms or an order note…") |
| 6 | **Tokens for another server** | `requireMcpAuth` checks signature, issuer, audience (this server's `/mcp`) and expiry; the user's token is never forwarded: Neon is reached as `stockroom_app`, email with Resend's key | `test/integration/auth/mcp-access.test.ts` |
| 7 | **Malformed or oversized input** | Strict zod schemas: SKU pattern, PO number pattern, quantities 1 to 100,000, up to 30 lines, each product once per order, note lengths; stock can't go below zero; counts can't be negative | `security.test.ts` (input validation), `inventory.test.ts` (below zero) |
| 8 | **History rewritten** | `stockroom_app` may insert stock movements and order activity but never update or delete them, and can't delete orders or truncate anything; stock on hand is derived from movements, never stored twice | `test-db/inventory.db.ts` ("history can't be changed or deleted") |
| 9 | **Secrets or personal data in logs and results** | Secrets live in the Secrets Store and Wrangler secrets, never in git; the Neon password is generated and piped into the secret, never printed; the audit log records tool, company, user, outcome and duration, never arguments or results; supplier emails aren't returned by the PO tools | `security.test.ts` (no secret or token in logs or results; audit lines without arguments) |
| 10 | **Abuse that runs up cost** | Per-user limits in the user's Durable Object: 20 write calls and 120 calls a minute | `security.test.ts` (read limit) |

## Secrets and rotation

| Secret | Kept in | Rotate |
| --- | --- | --- |
| Better Auth secret (`BETTER_AUTH_SECRET_STEP_21`) | Secrets Store | A new value; existing sessions and OAuth clients must reconnect; confirmations rotate with it (HKDF) |
| `stockroom_app` password (in `NEON_APP_URL`) | Wrangler secret | `node db/connect.ts --branch main`: a new random password, set in Postgres and in the secret in one run |
| Resend API key | Secrets Store | New key in Resend, update the store, revoke the old |

## Not covered (yet)

- **Hyperdrive:** the Worker connects to Neon directly, because the free plan's Hyperdrive configs are in use. TLS is required (`sslmode=require`); moving to Hyperdrive adds pooling, not security.
- **Sending orders to suppliers by email:** the Workflow marks an order sent and records the supplier's address. It doesn't email suppliers yet, so no message leaves the system on the model's or anyone's say-so.
- **Staging:** it needs its own D1 (all 10 are in use; RELEASING.md).
