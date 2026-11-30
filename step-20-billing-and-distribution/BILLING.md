# Billing: plans, limits and payment (step 20)

## The plans

| Plan | Price | Tool calls a month | Sales reports a month | Imported rows a month |
| --- | --- | --- | --- | --- |
| Free | $0 | 1,000 | 3 | 1,000 |
| Pro | $29 | 10,000 | 20 | 20,000 |
| Team | $99 | 50,000 | 100 | 100,000 |

The plans live in Neon (`plans`, migration 0016), with each paid plan's
Stripe price ID. A company's plan is in `company_plans`, and no row there
means Free. Usage resets on the 1st of each month (UTC).

### Why these numbers (what a company costs to serve)

These are rough figures from Cloudflare's and Neon's paid list prices, to
size the limits rather than to quote:

- **A tool call:**
  - Cloudflare: one Worker request, plus two Durable Object requests (the user's rate limit and the company meter), a D1 read (membership) and a KV read (the cached plan), about $0.000002 in all.
  - Neon: a short transaction, typically 5 to 30 ms of compute. On a paid plan that's roughly $0.00005 at most, once the database is awake.
  - 10,000 calls therefore cost about $0.50 to $1.
- **A sales report:** a Workflow run that reads up to a year of orders in pages (dozens of Neon queries and Workflow steps), roughly $0.01 to $0.05.
- **An imported row:** a share of a queue message plus an `INSERT` into Neon, roughly $0.00001.
- **Fixed costs:** the Workers Paid plan ($5/month) and Neon's paid plan ($19 and up), shared across companies.

Free covers a small trial company for a few cents. Pro at $29 covers its
heaviest legal use (10,000 calls, 20 reports, 20,000 rows) many times over,
which is the margin for fixed costs, support and email. Team prices the
larger allowances the same way.

## Where the check of who has paid goes

On the **server, on every tool call**, never in the model or a widget
(book lessons 17.9 and 20.15):

1. `tool-kit.ts`, after the permission check and the rate limit, calls `billing.checkToolCall(tool)`.
2. `BillingService` finds the company's plan: Neon `company_plans` and `plans`, cached in KV under `org:<orgId>:plan` for a minute.
3. It asks the company's **CompanyMeter** Durable Object, named `org:<orgId>`, to count one tool call against that plan's limit for this month. The object handles one request at a time, so twenty calls at once can't all slip under the limit.
4. At the limit, the call returns a recoverable error that says what happened, that nothing was done, when it resets, and how to get more:
   - for an Owner or Admin, an upgrade link that opens Stripe outside the chat;
   - for anyone else, "ask an Owner or Admin".
5. Reports (`start_sales_report`, `generate_sales_report`) also count against the monthly **reports** limit. Imports count their rows against **import rows**. `get_my_plan` and `upgrade_plan` never count, so a company over its limit can always look and upgrade.

**Background work re-checks the plan as it is now:**

- The import consumer counts each batch's rows before writing.
- The report Workflow checks the reports used against the current plan before it publishes.

A cancellation therefore stops queued work at its next check, instead of
letting it finish on a plan the company no longer has.

## Paying, outside the chat

- **`upgrade_plan`** is for an Owner or Admin.
  1. The server creates a Stripe Checkout session for the signed-in company and records the session ID against that company in Neon (`checkout_sessions`).
  2. Clients that support URL-mode elicitation get an `input_required` result whose `elicitation/create` (mode `url`) opens Stripe's page. Others get the link as text.
  3. A form never asks for card details.
- **Upgrade links** are `/billing/checkout?t=…`, from `get_my_plan`, the plan-limit message and the widget's "Upgrade" button (`app.openLink`).
  - The token is sealed with step 16's HMAC sealer, bound to the company, the person and the plan, and expires after 30 minutes.
  - When the link is opened, the server re-checks in D1 that the person is still an Owner or Admin, then creates and records the session and redirects to Stripe.
- **Cost confirmation:** when a report would use the month's last report on the plan, `start_sales_report` confirms first. It uses a form-mode elicitation stating the share ("uses 1 of the 3 reports … the last one left"), or the two-call fallback, with the step 16 sealed `requestState`.
- **The plan changes only when Stripe's webhook says so.** That's `POST /stripe/webhook`:
  - The `Stripe-Signature` header is checked first (HMAC-SHA256 over `t.body`, 5-minute tolerance).
  - The service role (`stockroom_projector`) can only call two SECURITY DEFINER functions:
    - `billing_apply_checkout` finds the company from the recorded session, never from `metadata` or `client_reference_id`;
    - `billing_apply_subscription` finds it from the recorded subscription.
  - Each stores the event ID (`stripe_events`), so a repeat is ignored, and compares `event.created` with the last change applied, so an older event is ignored.
  - After a change, the company's cached plan is cleared.

## Proof (`test/billing/billing.test.ts`, `test-db/billing.db.ts`)

| Attack | Test |
| --- | --- |
| A Member (not an Owner or Admin) tries to upgrade | refused |
| A webhook for company A's session names company B in its metadata | only A changes |
| A session the server never created | `unknown_session`, nothing changes |
| The same event twice | applied once (`duplicate` the second time) |
| An older event after a newer one | `stale`, the newer change stays |
| Twenty calls at once near the limit | exactly the allowance passes (in the Durable Object and through the tools) |
| A cancellation while an import is queued | the import is refused at its next batch |
| An unsigned or wrongly signed webhook | 400 |
| A tampered upgrade link, or one whose person was removed | 400 / 403 |
| The tools' role changing a plan, or recording a session for another company | refused by Postgres (permission / row-level security) |

## Setting up Stripe (test mode)

1. Create a Stripe account and stay in **test mode**.
2. In your own terminal, with your test secret key in the environment for one command only, run:

   ```bash
   read -s STRIPE_SECRET_KEY && export STRIPE_SECRET_KEY
   node db/stripe-setup.ts --branch step-08 --worker https://learn-mcp-step-20.stockroom-mms.workers.dev
   unset STRIPE_SECRET_KEY
   ```

   It creates the Pro and Team prices, writes their IDs into Neon, creates the webhook endpoint, and sets `STRIPE_WEBHOOK_SECRET` and `STRIPE_SECRET_KEY` as Wrangler secrets, without printing either.
3. Pay with Stripe's test card `4242 4242 4242 4242`, any future date and any CVC.

Until then the server runs, `get_my_plan` works and limits apply. An upgrade
says billing isn't set up.
