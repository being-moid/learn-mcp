import { z } from "zod";
import { defineTool } from "../tool-kit";

// The caller's company: which companies they belong to, and its settings.
// None of these takes a company: everything is for the company in the
// caller's token. There is deliberately no "switch company" tool: a
// connection speaks for one company for its whole life, so working in
// another means reconnecting and choosing it at sign-in.

const settings = z.object({
  currency: z.string(),
  fiscalYearStart: z.number(),
  salesThreshold: z.number(),
  updatedAt: z.string().optional(),
  updatedBy: z.string().optional(),
});

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const describe = (s: z.infer<typeof settings>) =>
  `currency ${s.currency}, financial year starts in ${MONTHS[s.fiscalYearStart - 1]}, large orders from ${s.salesThreshold.toFixed(2)} ${s.currency}` +
  (s.updatedAt ? ` (last changed ${s.updatedAt})` : " (the defaults)");

const listMyCompaniesTool = defineTool({
  name: "list_my_companies",
  requires: "sales:read",
  title: "List my companies",
  description:
    "List the companies the user belongs to, marking the one this connection works in. Every other tool works only in that current company. " +
    "To work in another company the user must reconnect this app and choose that company when signing in; no tool can switch it. Say so when they ask about another company.",
  input: z.object({}),
  output: z.object({ companies: z.array(z.object({ name: z.string(), current: z.boolean() })) }),
  hints: { readOnly: true, destructive: false, idempotent: true },
  run: async (_args, _ctx, { company }) => {
    const companies = await company.listMyCompanies();
    const lines = companies.map((c) => `- ${c.name}${c.current ? " (current: this connection works here)" : ""}`).join("\n");
    const others = companies.length > 1 ? "\nTo work in another of these, reconnect the app and choose it when you sign in." : "";
    return { content: [{ type: "text", text: `${companies.length} company(ies):\n${lines}${others}` }], structuredContent: { companies } };
  },
});

const getCompanySettingsTool = defineTool({
  name: "get_company_settings",
  requires: "sales:read",
  title: "Get company settings",
  description:
    "Get the current company's settings: its currency (amounts are labelled with it, not converted), the month its financial year starts, and the order total from which an order counts as large. " +
    "Use them when answering about financial years, large orders or currency.",
  input: z.object({}),
  output: settings,
  hints: { readOnly: true, destructive: false, idempotent: true },
  onFailure: "Tell the user the company settings can't be read right now.",
  run: async (_args, _ctx, { company }) => {
    const current = await company.getSettings();
    return { content: [{ type: "text", text: `Company settings: ${describe(current)}.` }], structuredContent: current };
  },
});

const updateCompanySettingsTool = defineTool({
  name: "update_company_settings",
  requires: "settings:manage",
  title: "Change company settings",
  description:
    "Change one or more of the current company's settings (Owners and Admins only): currency, fiscal_year_start, sales_threshold. Settings not given stay as they are. " +
    "It changes them for everyone in the company, so confirm with the user first. Members get a permission error: tell them to ask an Owner or Admin.",
  input: z.object({
    currency: z.string().regex(/^[A-Za-z]{3}$/, "A three-letter ISO 4217 code, e.g. USD, EUR, PKR.").optional().describe("Three-letter currency code, e.g. USD."),
    fiscal_year_start: z.number().int().min(1).max(12).optional().describe("The month the financial year starts, 1 (January) to 12."),
    sales_threshold: z.number().min(0).max(10_000_000).optional().describe("The order total from which an order counts as large."),
  }),
  output: settings,
  // It overwrites the previous values, but they can be set back: not destructive.
  hints: { readOnly: false, destructive: false, idempotent: true },
  onFailure: "Tell the user the settings were not changed and the database can't be reached right now.",
  run: async ({ currency, fiscal_year_start, sales_threshold }, _ctx, { company }) => {
    const saved = await company.updateSettings({ currency, fiscalYearStart: fiscal_year_start, salesThreshold: sales_threshold });
    return { content: [{ type: "text", text: `Saved. Company settings: ${describe(saved)}.` }], structuredContent: saved };
  },
});

const playbookText = z.string().max(600, "At most 600 characters.");

const updateCompanyPlaybookTool = defineTool({
  name: "update_company_playbook",
  requires: "playbook:manage",
  title: "Change the company playbook",
  description:
    "Change the current company's playbook (Owners and Admins only): its sales targets, product terms and sign-off steps, each as plain text up to 600 characters. Fields not given stay as they are; an empty string clears one. " +
    "The text becomes the company-playbook skill that this company's users get (quoted as the company's data). Confirm the wording with the user first.",
  input: z.object({
    sales_targets: playbookText.optional().describe('E.g. "Monthly revenue at least 3,500 USD; at least 15 orders a month."'),
    product_terms: playbookText.optional().describe('E.g. "Bulk olive oil only in cases of 4; chilled goods delivered within 24 hours."'),
    sign_off_steps: playbookText.optional().describe('E.g. "Orders over 1,000 USD: approved by the sales manager, then finance."'),
  }),
  output: z.object({ salesTargets: z.string(), productTerms: z.string(), signOffSteps: z.string(), version: z.number(), updatedAt: z.string().optional() }),
  // It overwrites the previous text, which can be written back: not destructive.
  hints: { readOnly: false, destructive: false, idempotent: false },
  onFailure: "Tell the user the playbook was not changed and the database can't be reached right now.",
  run: async ({ sales_targets, product_terms, sign_off_steps }, _ctx, { skills }) => {
    const saved = await skills.updatePlaybook({ salesTargets: sales_targets, productTerms: product_terms, signOffSteps: sign_off_steps });
    return {
      content: [{ type: "text", text: `Saved the company playbook as version ${saved.version}. Clients will ask users to approve the updated company-playbook skill.` }],
      structuredContent: saved,
    };
  },
});

export const companyTools = [listMyCompaniesTool, getCompanySettingsTool, updateCompanySettingsTool, updateCompanyPlaybookTool];
