# Changelog

What changed for people using the Stockroom sales server, newest first. Every
production release adds an entry (see RELEASING.md).

## 0.20.0: plans and billing (step 20)

- Plans: Free, Pro ($29) and Team ($99), with monthly limits on tool calls, sales reports and imported rows, counted per company and checked on every call. At a limit, calls are refused with a clear message and an upgrade link.
- New tools: `get_my_plan` (with the plan-usage widget) and `upgrade_plan` (Stripe Checkout, outside the chat). The plan changes when Stripe's webhook confirms payment.
- The month's last sales report asks to confirm its cost first.
- `/privacy` and `/terms` pages for the directories.

## 0.19.0: the intent-driven dashboard (step 19)

- New tools: `show_sales_dashboard` (the whole picture in one view) and `get_sales_kpis` (a month's headline numbers with changes).
- New widgets from one widget library: sales-dashboard, kpi-cards, report (for `get_report_status`) and records-table (for `view_draft`, `get_import_status`, `answer_business_question`, `list_recent_events`). The existing widgets now use the same building blocks.
- The monthly-sales-review skill (1.2.0) starts with the KPI cards and knows when to show the dashboard instead.

## 0.18.0: environments and safe releases (step 18)

- Staging (`learn-mcp-step-20-staging`) and production (`learn-mcp-step-20`) run apart, each with its own accounts, companies, data and secrets. Connect to each separately.
- Releases go through staging (end-to-end suite and tool-selection evals), a person's approval, then 10% of traffic before 100%, with an automatic rollback.
- No tool changes.

## 0.17.0: tests, evals and observability (step 17)

- Every tool call is logged as structured data (no arguments or personal data) and traced.
- No tool changes.
