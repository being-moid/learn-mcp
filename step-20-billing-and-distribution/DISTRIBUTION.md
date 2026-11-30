# Distribution: directory listings (step 20)

## Public listing or custom connector?

| | Public directory listing | Custom connector (a URL you share) |
| --- | --- | --- |
| Who finds it | anyone browsing Claude's Connectors Directory or ChatGPT's plugin directory | only people you give the URL to |
| Review | Anthropic's and OpenAI's review, before listing and on changes | none |
| Fits | a product sold to many companies (Stockroom's sales assistant) | one client's private server, a pilot, or anything not ready for review |

Stockroom sells to many small distributors, so it aims for **public
listings**. Until they're approved, customers add the server as a custom
connector with the `/mcp` URL, which is how every step so far has been
tested.

## Checklist (the build-mcp-app directory checklist, plus Claude's and OpenAI's submission pages)

| Area | Requirement | Status |
| --- | --- | --- |
| Auth | OAuth (DCR or CIMD), no static tokens | ✅ Better Auth OAuth 2.1 with PKCE S256, CIMD and DCR, audience-bound tokens (steps 04, 16) |
| Tool annotations | `title`, plus `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint` where it reaches outside | ✅ required by the tool kit for every tool; `upgrade_plan` is `openWorldHint: true` (Stripe) |
| Tool names | ≤ 64 characters, snake case | ✅ all 37 |
| Tool descriptions | say what it does, returns and doesn't do; no instructions aimed at other tools | ✅ (checked by the tool-selection and dashboard evals) |
| Destructive actions | ask the user first | ✅ elicitation confirmations, plus a two-call fallback (step 16) |
| Payments | never collect card details in chat or widgets; use the provider's page | ✅ Stripe Checkout via URL-mode elicitation or a link (`app.openLink`) |
| Widget theming | transparent background, `color-scheme: light dark`, host CSS tokens | ✅ (`widget.css`, the page head, `useHostStyles`) |
| Widget layout | inline height ≤ 500px, no nested scroll, 44pt touch targets, WCAG AA in both themes | ⚠️ buttons are 44px; **the sales dashboard can be taller than 500px** with every section filled, so collapse it to KPIs and chart with "show more" before submitting |
| External links | `app.openLink`; declare origins in "Allowed link URIs" | ✅ links go through `app.openLink`; declare `https://learn-mcp-step-20.stockroom-mms.workers.dev` and `https://checkout.stripe.com` |
| Helper tools | widget-only tools hidden with `_meta.ui.visibility: ["app"]` | ✅ none needed: every tool is useful to the model too |
| Privacy policy | a public URL | ✅ `/privacy` (draft: lawyer review needed) |
| Terms of service | a public URL | ✅ `/terms` (draft: lawyer review needed) |
| Support contact | an email or page | ⚠️ placeholder addresses (`privacy@`, `legal@stockroom.example`); use a real monitored inbox |
| Test account for reviewers | working credentials with sample data | 📝 plan below |
| Screenshots | 3–5 PNGs, ≥ 1000px wide, the app's response only (no prompt text) | 📝 list below; taken at the end with the connector tests |
| Data handling | no data used for training; company isolation | ✅ stated in the privacy policy, proved by the cross-tenant suites |
| Production readiness | stable URL, monitoring, rollback | ✅ staging, gated releases and rollback (step 18); logs and traces (step 17) |

## Test account plan for reviewers

- A dedicated company, **"Directory Review Co"**, seeded with the demo sales data (`npm run db:seed`), its own catalogue and policies.
- Two accounts: `reviewer-owner@…` (Owner) and `reviewer-member@…` (Member), each with a strong password shared only through the submission form. Emails are confirmed in advance.
- The company is on **Pro**, set by a test-mode Stripe subscription, so reviewers can see limits and the upgrade flow without real money. Stripe's test card is given in the notes.
- Usage is reset before each review. The company has no real customers, and nothing it holds is personal.
- The review notes walk through five prompts:
  1. "Give me my sales dashboard" (dashboard widget)
  2. "Record an order for Corner Market: 2 Olive Oil 1L" (write)
  3. "Clear my draft" (destructive, asks to confirm)
  4. "What plan are we on?" (plan widget)
  5. "Upgrade us to Team" (Stripe test checkout in the browser)

## Screenshots to take (both directories)

1. The sales dashboard widget (KPIs, chart, latest orders) in Claude.
2. The orders table with "Load more", in ChatGPT.
3. The order form widget.
4. The confirmation form for a destructive action ("type CLEAR").
5. The plan and usage widget, with the upgrade button.

Crop each to the app's response, at 1000px wide or more, light and dark.

## Claude: Connectors Directory submission

- **Fields:** name "Stockroom", a short and a long description, the `/mcp` URL, the OAuth details (CIMD supported), the icon, the screenshots, the privacy policy URL, the terms URL, the support contact, the test account, and the allowed link URIs.
- Review criteria to re-read just before submitting: annotations, auth, widget layout, no payment collection in chat.

## ChatGPT: plugin directory submission

- **Fields:** a plugin built on the same MCP server URL (OAuth), name, descriptions, icon, screenshots, privacy policy, terms, support contact, test credentials, and the regions and categories.
- ChatGPT's plugin directory replaced its app directory. Check the current submission page for any new required fields on the day.

## Still missing before a real submission

1. **Legal review** of `PRIVACY.md` and `TERMS.md`, and a real company name, address and support inbox in them.
2. **A custom domain** (for example `mcp.stockroom.example`). The `workers.dev` URL works, but a product listing should own its address, and connectors must be re-added if it changes later (step 18's notes).
3. **Stripe set up** (`db/stripe-setup.ts`), then **live mode** for real payments, with Stripe's own account review.
4. **The dashboard widget's height** kept to 500px or less (see the checklist).
5. **The screenshots and the reviewer company**, made at the end with the connector tests.
6. **The icon** (512×512 PNG) and the listing copy.
