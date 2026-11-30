# Changelog

What changed for people using the Stockroom sales server, newest first. Every
production release adds an entry (see RELEASING.md).

## 0.18.0: environments and safe releases (step 18)

- Staging (`learn-mcp-step-18-staging`) and production (`learn-mcp-step-18`) run apart, each with its own accounts, companies, data and secrets. Connect to each separately.
- Releases go through staging (end-to-end suite and tool-selection evals), a person's approval, then 10% of traffic before 100%, with an automatic rollback.
- No tool changes.

## 0.17.0: tests, evals and observability (step 17)

- Every tool call is logged as structured data (no arguments or personal data) and traced.
- No tool changes.
