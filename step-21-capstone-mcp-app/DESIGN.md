# Stockroom Inventory: design (step 21 capstone)

Stockroom's next product: an AI-native inventory and purchasing app for the
same small distributors and retailers. Staff run the stockroom by asking
Claude or ChatGPT ("what's running low?", "order more olive oil from
Andalus", "the Andalus delivery just arrived"), and the right screen appears
in the chat. This file is the agreed design. NOTES.md, written at the end,
carries the decisions, results and the demo.

## The client's needs (from the brief)

- **Who uses it:** stockroom staff, who count, receive and adjust stock and draft orders; managers, who approve purchase orders and watch stock value and low stock; owners.
- **The jobs:**
  - know what's low before it runs out;
  - reorder from the right supplier;
  - get orders approved by a manager;
  - know when deliveries are late;
  - keep stock levels right after deliveries and counts.
- **Many small companies** use one deployment, and none may ever see another's stock, suppliers or orders.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    C[Claude / Claude Desktop]
    G[ChatGPT]
  end
  C & G -->|MCP over HTTPS + OAuth| W["Worker learn-mcp-step-21<br/>createMcpHandler, tools, widgets"]
  W -->|auth, companies, roles| D1[(D1 learn-mcp-auth-step-21)]
  W -->|"inventory data, row-level security<br/>as stockroom_app"| N[("Neon project stockroom-inventory")]
  W -->|company settings cache| KV[(KV)]
  W -->|"PO draft + rate limit<br/>org:&lt;orgId&gt;:user:&lt;userId&gt;"| DO[UserState Durable Object]
  W -->|start, approve, delivered| WF["PurchaseOrderWorkflow<br/>approval -> sent -> delivery, reminders"]
  WF --> N
```

- **Hosting:** one Worker at `/mcp`, built on step 20's skeleton (auth, tool kit, widgets, telemetry, confirmations), with the sales code removed.
- **Sign-in:** Better Auth with OAuth on a new D1 database, `learn-mcp-auth-step-21`, with the organization plugin for companies.
- **Roles:**
  - **Owner**: everything.
  - **Manager** (built-in `admin`): approves purchase orders, manages products, suppliers, people and settings.
  - **Staff** (built-in `member`): reads stock, records movements, drafts and submits purchase orders.
- **Data:** a new Neon project, `stockroom-inventory`. The `main` branch is production, and `staging` and `dev` are its own branches.
  - Every table carries `org_id`, with forced row-level security on `app.tenant_id`, set per transaction by `forTenant`.
  - The Worker connects as `stockroom_app` (no BYPASSRLS).
  - The free plan's 10 Hyperdrive configs are all in use by the earlier steps, so the Worker connects to Neon directly with `pg`. The connection string (the role's random password) is a Wrangler secret set by the setup script and never printed. Hyperdrive comes back when a slot is free: same code, one binding.
- **Tenancy:**
  - The company comes only from the token.
  - Membership and role are re-read on every call.
  - Durable Object names are `org:<orgId>:user:<userId>`.
  - Workflow runs carry the tenant envelope and re-check the acting user before each consequential step.
  - KV keys are `org:<orgId>:settings`.
  - There's a cross-tenant suite.

## Data model (3NF, `db/migrations/0001_inventory.sql`)

| Table | Holds | Key |
| --- | --- | --- |
| `suppliers` | name, email, lead time (days), terms note | `(org_id, supplier_id)` |
| `products` | SKU, name, unit, unit cost, reorder point, reorder quantity, preferred supplier | `(org_id, product_id)`, unique `(org_id, sku)` |
| `stock_movements` | every change: receipt, sale, adjustment, count correction; quantity change, reference, note, who | `(org_id, movement_id)` |
| `purchase_orders` | number, supplier, status (`submitted`, `approved`, `sent`, `received`, `cancelled`, `rejected`), who created and approved it, expected date, note | `(org_id, po_id)`, unique `(org_id, po_number)` |
| `purchase_order_lines` | product, quantity, unit cost at order time | `(org_id, po_id, line_no)` |
| `po_activity` | the order's history: submitted, reminder sent, approved, sent, received | `(org_id, po_id, at)` |

The stock on hand is derived (the sum of a product's movements), never
stored twice, so a level can't drift from its history. A view,
`stock_levels`, gives on-hand, value, and whether it's below the reorder
point.

## Tools

All tools are scoped to the caller's company. Each takes a strict zod input
and carries annotations.

| Tool | Permission | Hints | Widget |
| --- | --- | --- | --- |
| `list_stock` (filters: search, low only, supplier) | inventory:read | read-only | stock-table |
| `get_product` (one product with recent movements) | inventory:read | read-only | – |
| `record_stock_movement` (receipt, sale, adjustment, count) | inventory:write | write | – |
| `add_product`, `update_product` | products:manage | write, idempotent update | – |
| `list_suppliers`, `add_supplier` | inventory:read / products:manage | read / write | – |
| `open_reorder_form` (low-stock items for a supplier, prefilled) | purchasing:create | read-only | reorder-form |
| `create_purchase_order` | purchasing:create | write | po-card |
| `list_purchase_orders`, `get_purchase_order` | inventory:read | read-only | po-card (one order) |
| `approve_purchase_order`, `reject_purchase_order` | purchasing:approve | write | po-card |
| `receive_purchase_order` (records receipt movements) | inventory:write | write | po-card |
| `cancel_purchase_order` | purchasing:approve | **destructive**, confirms (elicitation, or the two-call fallback) | – |
| `inventory_dashboard` | inventory:read | read-only | inventory-dashboard |
| `list_company_members`, `invite_member`, `assign_member_role`, `remove_member`, roles tools, settings tools | as in step 16 | as in step 16 | – |
| **Extra:** `add_to_po_draft`, `view_po_draft`, `submit_po_draft`, `clear_po_draft` (destructive, confirms) | purchasing:create | as marked | records-table |

## Screens (MCP Apps, from step 19's widget library)

- **stock-table:** products with on-hand quantity, reorder point and a low-stock flag, plus a "Reorder" button that asks the host to call `open_reorder_form`.
- **reorder-form:** a supplier's low items prefilled with reorder quantities, editable. Submitting calls `create_purchase_order`.
- **po-card:** one purchase order: supplier, lines, total, status timeline, and the next action for the caller's role.
- **inventory-dashboard:** KPI cards (stock value, items below their reorder point, orders awaiting approval, orders overdue), the low-stock list and recent movements.

## Extras chosen

1. **Consistent per-user state (Durable Objects): a purchase-order draft.**
   - *Need:* staff build an order over several messages while walking the shelves ("add 6 olive oil… and 2 rice… actually make it 4").
   - *Why not simpler:* keeping the draft in the conversation loses it across chats and clients. KV is eventually consistent, so two quick additions could overwrite each other. A Neon draft table would put half-finished work in the business database. The draft belongs to one user and must be exactly right under quick successive calls, which is what a Durable Object gives.
   - *Running cost:* a few Durable Object requests per draft, cents per company per month (Workers Paid includes 1 million requests).
2. **Multi-step job with waiting (Workflows): purchase-order approval and delivery.**
   - *Need:*
     - A submitted order waits for a manager, with a reminder after a day, and is cancelled after three days unapproved.
     - Once approved, it's marked sent to the supplier.
     - It then waits for the delivery, up to the supplier's lead time plus a grace period, with reminders when it's late.
   - *Why not simpler:* a cron job scanning orders would need its own state machine and retry logic, and a queue can't wait days for an event. A Workflow keeps each order's steps, waits (`step.waitForEvent`, `step.sleep`) and retries durably, and re-checks the approver's role right before it acts.
   - *Running cost:* each order is a handful of Workflow steps and Neon writes, well under a cent.

## Extras left out (one line each)

- **Resources and prompts:** a reorder starts from a question, not a template; the dashboard and stock table already give the starting points.
- **SSO:** the target customers are small shops with no identity provider of their own.
- **Enterprise tier:** no customer needs a dedicated database yet; the tenant router can add it later.
- **Search by meaning:** the catalogue is small and searched by name or SKU; there are no documents to answer from.
- **KV for the catalogue:** stock levels must be exact, so they always come from Neon. KV stays only for company settings, as in step 07.
- **Skills (weekly-reorder-review):** the reorder form already lists what's low with suggested quantities, so a skill would repeat it for now.
- **Queues (bulk import):** customers start with tens of products, entered by tool; CSV import waits until a customer brings a large catalogue.
- **Tasks:** no single long job needs a task face; the purchase-order Workflow is followed through the PO card and its status.
- **Events:** the dashboard shows low stock and overdue orders when asked; push events wait for wider client support.
- **Self-serve billing:** the first customers are invoiced directly, so a price is set (CLIENT.md) but there's no Stripe checkout yet.
- **Directory listing:** shared as a custom connector with the first customers until the product is proven.

## Fallbacks

- **Elicitation:** destructive tools have the two-call confirmation token for clients without elicitation (step 16).
- **MCP Apps:** every tool also answers in plain text, so clients without widgets still work.
- **Workflows:** run on the server, so no client support is needed. The order's status is always readable with `get_purchase_order`.
