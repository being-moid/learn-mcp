# Client validation: Stockroom Inventory (step 21)

**The sections marked "to fill in" must come from a real conversation**: a
small business, or a classmate playing one. They're left blank on purpose:
discovery notes, feedback and acceptance results are evidence, so they can't
be written in advance. Everything else (the proposal and the price) is ready
to adapt to what the client says.

## 1. Discovery (30-minute interview), to fill in

- **Business:** name, what they sell, how many products, people in the stockroom, suppliers.
- **How they track stock today:** spreadsheet, paper, a POS export? How often do they count?
- **What goes wrong:** running out, over-ordering, orders nobody approved, late deliveries nobody chased?
- **Who orders, and who approves:** is there a rule (for example orders over a certain amount)?
- **Which AI apps they already use** (Claude, ChatGPT), and on what devices.
- **What would make it worth paying for.**

Questions to ask:

1. Walk me through the last time something ran out. When did you notice, and what did you do?
2. How do you decide how much to reorder, and from whom?
3. Who has to say yes before an order goes to a supplier?
4. How do you know an order is late?
5. What would you never want an assistant to do without asking?

## 2. Proposal (one page)

**Problem:** stock runs out before anyone notices; reorders depend on one
person's memory; orders go out unapproved, or wait for approval nobody
remembers to give; late deliveries aren't chased.

**What we'll deliver:** Stockroom Inventory, connected to their Claude or
ChatGPT:

- Ask "what's low?" and see the stock table; "reorder" opens a form with suggested quantities from their reorder points.
- Purchase orders go to a manager for approval. The app reminds the manager, cancels after three days unapproved, marks the order sent, and flags late deliveries.
- Record sales, deliveries, breakages and counts in plain words; stock is always the sum of its history.
- A dashboard: stock value, low items, orders awaiting approval, overdue deliveries.
- Their own company space: their staff, their roles (Manager, Staff), their data, invisible to every other customer.

**Out of scope (for this phase):** emailing orders to suppliers
automatically; bulk import of a large catalogue (CSV); point-of-sale
integration; multiple warehouses or locations; barcode scanning; accounting
exports. Each can come later at a separate price.

**Timeline:** a two-week pilot with their real catalogue (up to 200 products),
then a monthly subscription.

## 3. Price

**Suggested price: $79 a month per company** (up to 15 users and 2,000
products), plus a one-off $300 setup: loading their catalogue and suppliers,
setting reorder points, and a training call.

What it costs to run (list prices, rough, to show the margin):

| Cost | Per month |
| --- | --- |
| Cloudflare Workers Paid (shared across customers) | $5, plus usage. A busy company makes about 15,000 tool calls a month: about $0.30 of requests, Durable Object and D1 calls |
| Workflows (purchase orders) | a few hundred orders a month: well under $0.10 |
| Neon (shared across customers) | the paid plan starts at $19. A small company's queries are seconds of compute a day, so about $1 to $2 each at 20 customers |
| Resend (invitation emails) | free tier |
| Claude or ChatGPT | the client's own subscription; nothing on our side |
| Support and maintenance | the real cost: about 1 hour a month per customer |

At $79, infrastructure is under $3 per company, and the rest pays for
support, maintenance and new features. A comparable stock tool costs $50 to
$150 a month, and needs its own app and training. This one works in the AI
app the staff already use.

## 4. Demo notes, to fill in

The date, who attended, what was shown (use the demo script in NOTES.md),
what they tried themselves, and their feedback in their own words.

## 5. Acceptance tests (in the client's words), to fill in after they try it

| # | Test (their words) | Passed / failed | Notes |
| --- | --- | --- | --- |
| 1 | "I ask what's running low and see it straight away, with how many to order." | | |
| 2 | "Staff can put an order together but can't send it without my OK." | | |
| 3 | "If I forget to approve, it reminds me, and doesn't sit there forever." | | |
| 4 | "When the delivery comes, saying so updates the stock." | | |
| 5 | "Nobody from another shop can ever see our stock or suppliers." | | |

(Replace these with the five the client actually says, then mark each one
after they try the app.)
