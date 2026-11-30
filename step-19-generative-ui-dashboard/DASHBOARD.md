# The intent-driven sales dashboard (step 19)

There are no menus and no fixed dashboard page. The user says what they want
in plain language. The model picks the tool, the tool returns live data for
the user's company, and the host shows the widget linked to that tool. The
interface is built from the request, a few predictable pieces at a time.

## Architecture

```
user's words ──> model ──> tool (MCP) ──> services ──> Neon (RLS) · UserState DO · queue records · Workflow runs
                   │            │
                   │            └── structuredContent + text ──> host renders the tool's widget (ui://stockroom/*)
                   └── skills (monthly-sales-review, company-playbook) say which tools, in which order
```

- **Tools** decide the data. Each runs for the signed-in user's company only, and the widget never fetches anything itself.
- **Widgets** decide the look. They are linked to tools with `_meta.ui.resourceUri`, rendered by the host in a sandboxed iframe, and themed by the host.
- **Skills** decide the sequence for multi-step intents, such as a monthly review.
- **Text** is always returned too, so a client without MCP Apps still gets a full answer.

## The widget library (`widgets/lib.tsx`)

There are five building blocks, each with plain props, no fetching, and host theming:

| Block | Props | Used by |
| --- | --- | --- |
| `KpiCards` | `kpis: { id, label, value, format, change?, hint? }[]` | kpi-cards, sales-dashboard, sales-chart, report, records-table (imports) |
| `DataTable` | `columns: { key, label, format? }[]`, `rows`, `empty` | orders-table, records-table, sales-dashboard, report |
| `BarChart` | `rows: { label, value }[]`, `valueFormat`, `label` | sales-chart, sales-dashboard, report |
| `Field` | `label`, an input | order-form |
| `ReportView` | `title`, `summary` (a report's figures), `footer` | report, task-status |

Plus `Section`, the titled block a dashboard is laid out in. All formats
(money, count, percent) come from one `format()` function.

They make up eight widgets (`ui://stockroom/<name>.html`). The descriptions,
which the model reads, live in `src/presentation/mcp/widgets/index.ts`:

| Widget | Tool(s) | Shows |
| --- | --- | --- |
| `sales-dashboard` | `show_sales_dashboard` (new) | KPIs, revenue by month, latest orders, my draft, my imports, reports |
| `kpi-cards` | `get_sales_kpis` (new) | a month's revenue, orders, average order, year to date, with changes |
| `sales-chart` | `get_sales_summary` | totals plus bars by month, product or customer |
| `orders-table` | `list_orders` | orders, with Load more |
| `order-form` | `open_order_form` | order entry, submitting through `create_order` |
| `records-table` | `view_draft`, `get_import_status`, `answer_business_question`, `list_recent_events` | a short list as a table (one adapter per result shape) |
| `report` | `get_report_status` | a report's progress, or the finished report |
| `task-status` | `generate_sales_report` | a running report task, then the finished report |

## Where each widget's data comes from

| Source | Feeds |
| --- | --- |
| Neon, under row-level security | KPIs, charts, orders, business questions, report figures |
| The user's `UserState` Durable Object | the draft (`view_draft`, the dashboard's "My draft") |
| The import queue's records (Neon `imports`) | `get_import_status`, the dashboard's "My imports" (the user's own) |
| The sales-report Workflow's runs (Neon `reports` plus the Workflow) | `get_report_status`, `task-status`, the dashboard's "Reports" (the company's) |
| The events log | `list_recent_events` |

## Ten intents, and what each one produces

| # | The user says | Tools (in order) | Skill | Widgets |
| --- | --- | --- | --- | --- |
| 1 | "Give me my sales dashboard." / "Where do things stand?" | `show_sales_dashboard` | – | sales-dashboard |
| 2 | "How are sales doing this month?" | `get_sales_kpis` | – | kpi-cards |
| 3 | "How did October compare with September?" | `get_sales_kpis` (month 2026-10) | – | kpi-cards |
| 4 | "Do the monthly review for November." | `get_sales_kpis`, `get_sales_summary` ×3 (month, product, customer), `answer_business_question` ×2, `get_company_settings` | monthly-sales-review (and company-playbook) | kpi-cards, sales-chart ×3, records-table ×2, then a written summary |
| 5 | "Which products sell best?" | `get_sales_summary` (product) | – | sales-chart |
| 6 | "Show me last week's orders." | `list_orders` (from/to) | – | orders-table |
| 7 | "I need to put in an order for Green Grocer." | `open_order_form` (customer) | – | order-form, then `create_order` from the form |
| 8 | "What's on my draft? Place it." | `view_draft`, then `submit_draft` | – | records-table |
| 9 | "How's my import going?" | `get_import_status` | – | records-table (KPIs for rows done and failed, then the failed rows) |
| 10 | "Run the half-year report, and tell me when it's ready." | `generate_sales_report` (task), later `get_report_status`, then `approve_report` (an admin) | – | task-status, report |

These 10 intents, worded a few different ways, are the 20 prompts in
`evals/dashboard/prompts.json`.

## Governance

Generative UI is only safe when the server, not the model, holds the rules:

- **Auth:** every tool call carries the user's OAuth token, and the company comes from the token. A widget's own calls (Load more, the order form's submit, the report poll) are ordinary `tools/call` requests, checked the same way.
- **Annotations:** both new tools are read-only (`readOnlyHint: true`), so hosts can run them without asking.
- **Permissions:** each tool checks its permission on every call. The dashboard leaves out the draft section for a user without `sales:write`, rather than showing it empty.
- **Confirmations:** destructive actions reached from any view (`clear_draft`, `remove_member`, and so on) still ask the user first (step 16).
- **Untrusted data:** the dashboard returns customer names, so its result is marked as data (`io.stockroom/untrusted-data`).
- **Isolation:** drafts and imports are the user's own, and reports and figures the company's. `test/integration/mcp/tools/dashboard.test.ts` proves it for two users in two companies.

## Evaluating it

```bash
npm test                                  # both eval sets checked against tools/list, every widget covered
npm run evals -- --set dashboard          # the 20 prompts through the Claude API (needs ANTHROPIC_API_KEY, EVAL_MCP_TOKEN)
```

The manual pass in claude.ai, Claude Desktop and ChatGPT uses the same 20
prompts. Record the results in `evals/dashboard/results/manual.md`.

## Retrospective notes, to be written up in NOTES.md

Where generative UI helps:

- **Open questions.** "Where do things stand?" and "how did October go?" have no single right screen. The model picks between the dashboard, KPI cards and a chart from the words, and a fixed app would need a menu for each.
- **Mixed sources.** One request can show Neon figures, the user's draft, their imports and report runs side by side, without the user knowing where each lives.
- **Following up in context.** "Now just the products" turns the dashboard into a product chart in the same conversation.
- **The text fallback.** The same tools work in clients without widgets.

Where a fixed UI is better:

- **Repeated, dense work.** Entering 30 orders, or scanning the same table every morning, is quicker in a fixed screen with keyboard shortcuts and saved filters. That is why the order form exists as a widget rather than a chat exchange.
- **Exact, comparable layouts.** A finance team comparing months wants the same chart in the same place every time. The model may choose a different but valid view for the same words (the eval set's "acceptable" tools exist for this reason).
- **Discoverability.** Users don't know the dashboard exists unless they ask. A fixed UI shows its options.
- **Cost and speed.** Every view costs a model turn. A fixed page is one request.
