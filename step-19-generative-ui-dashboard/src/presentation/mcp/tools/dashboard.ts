import { z } from "zod";
import { chooseMonth, monthLabel, salesKpis, type MonthTotal } from "../../../domain/dashboard";
import { can } from "../../../domain/entities/membership";
import type { Services } from "../../../composition";
import { defineTool } from "../tool-kit";

// The intent-driven dashboard (step 19). Two tools the model reaches for when
// the user asks how sales are going, rather than for one list or chart:
//   get_sales_kpis        headline numbers for a month          -> kpi-cards widget
//   show_sales_dashboard  the whole picture in one view         -> sales-dashboard widget
// Both read the company's monthly totals from Neon. The dashboard also reads
// the user's draft (their Durable Object), their imports (the queue's
// records) and the company's reports (the Workflow's runs), so one request
// shows everything the server knows about the user's sales day.
// DASHBOARD.md maps ten intents to tools and widgets.

const READ_ONLY = { readOnly: true, destructive: false, idempotent: true } as const;
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "A month as YYYY-MM, e.g. 2026-11.");
const kpi = z.object({
  id: z.string(),
  label: z.string(),
  value: z.number(),
  format: z.enum(["money", "count"]),
  change: z.number().nullable(),
  hint: z.string(),
});

const today = () => new Date().toISOString().slice(0, 10);

/** Monthly totals from January of last year through today: enough for this month, last month and year to date. */
async function monthTotals(sales: Services["sales"]): Promise<MonthTotal[]> {
  const now = today();
  const summary = await sales.summary("month", { from: `${Number(now.slice(0, 4)) - 1}-01-01`, to: now }, 50);
  return summary.rows.map((r) => ({ key: r.key, orders: r.orders, revenue: r.revenue }));
}

function kpiText(label: string, kpis: ReturnType<typeof salesKpis>): string {
  const fmt = (k: (typeof kpis)[number]) => (k.format === "money" ? `$${k.value.toFixed(2)}` : String(k.value));
  const change = (k: (typeof kpis)[number]) => (k.change === null ? "" : ` (${k.change >= 0 ? "+" : ""}${k.change}% ${k.hint})`);
  return `${label}:\n${kpis.map((k) => `- ${k.label}: ${fmt(k)}${change(k)}`).join("\n")}`;
}

const getSalesKpisTool = defineTool({
  name: "get_sales_kpis",
  requires: "sales:read",
  title: "Show sales KPIs",
  description:
    "Show the user's company's headline sales numbers for one month as KPI cards: revenue, number of orders, average order value and revenue for the year to date, each with its change against the month before (US dollars). " +
    "Use it when the user asks how sales are doing, for this month's numbers, or how a month compares with the last. Without month, it uses the current month, or the latest month with sales if the current one has none yet (the result says which). " +
    "For the whole picture with orders, drafts, imports and reports use show_sales_dashboard; for a chart over many months use get_sales_summary. It only reads data.",
  input: z.object({ month: month.optional().describe("The month, YYYY-MM. Defaults to the current month (or the latest with sales).") }),
  output: z.object({ month: z.string(), monthLabel: z.string(), kpis: z.array(kpi), note: z.string().optional() }),
  hints: READ_ONLY,
  widget: "kpi-cards",
  onFailure: "Tell the user the sales figures can't be read right now.",
  run: async (args, _ctx, { sales }) => {
    const totals = await monthTotals(sales);
    const chosen = chooseMonth(totals, today(), args.month);
    const kpis = salesKpis(totals, chosen.month);
    const label = monthLabel(chosen.month);
    const note = chosen.defaulted ? `No orders yet this month, so these are ${label}'s figures.` : undefined;
    return {
      content: [{ type: "text", text: `${kpiText(label, kpis)}${note ? `\n${note}` : ""}` }],
      structuredContent: { month: chosen.month, monthLabel: label, kpis, ...(note ? { note } : {}) },
    };
  },
});

const showSalesDashboardTool = defineTool({
  name: "show_sales_dashboard",
  requires: "sales:read",
  title: "Show the sales dashboard",
  description:
    "Show the user's sales dashboard in one view: KPI cards for the month, revenue by month for the last year, the latest orders, the user's own draft order, their recent imports and the company's recent sales reports. " +
    "Use it when the user wants an overview, a dashboard, a morning summary or 'where do things stand', rather than one specific list or number. " +
    "For one specific thing, the focused tool is better: get_sales_kpis (numbers), get_sales_summary (a chart), list_orders (orders), view_draft, get_import_status or get_report_status. It only reads data.",
  input: z.object({}),
  output: z.object({
    month: z.string(),
    monthLabel: z.string(),
    kpis: z.array(kpi),
    monthly: z.array(z.object({ month: z.string(), revenue: z.number() })),
    latestOrders: z.array(z.object({ orderNumber: z.string(), orderDate: z.string(), customer: z.string(), total: z.number() })),
    draft: z.object({ customer: z.string().nullable(), lines: z.array(z.object({ product: z.string(), quantity: z.number() })) }).nullable(),
    imports: z.array(z.object({ importId: z.string(), status: z.string(), totalRows: z.number(), createdAt: z.string() })),
    reports: z.array(z.object({ reportId: z.string(), year: z.number(), status: z.string(), currentStep: z.string(), createdAt: z.string() })),
  }),
  hints: READ_ONLY,
  widget: "sales-dashboard",
  records: true,
  onFailure: "Tell the user the dashboard can't be built right now, and offer get_sales_kpis or list_orders instead.",
  run: async (_args, _ctx, { sales, drafts, imports, reports, caller }) => {
    // Independent sources, read together.
    const [totals, page, draft, recentImports, recentReports] = await Promise.all([
      monthTotals(sales),
      sales.listOrders({ limit: 5 }),
      // The draft needs sales:write; a Member without it simply has no draft section.
      can(caller, "sales:write") ? drafts.view() : Promise.resolve(null),
      imports.recent(3),
      reports.recent(3),
    ]);
    const chosen = chooseMonth(totals, today());
    const kpis = salesKpis(totals, chosen.month);
    const label = monthLabel(chosen.month);
    const latestOrders = page.orders.map((o) => ({ orderNumber: o.orderNumber, orderDate: o.orderDate, customer: o.customer, total: o.total }));
    const monthly = totals.slice(-12).map((t) => ({ month: t.key, revenue: t.revenue }));
    const text = [
      kpiText(label, kpis),
      `Latest orders: ${latestOrders.map((o) => `${o.orderNumber} ${o.customer} $${o.total.toFixed(2)}`).join("; ") || "none"}.`,
      draft ? `Draft: ${draft.lines.length} line(s)${draft.customer ? ` for ${draft.customer}` : ""}.` : null,
      `Imports: ${recentImports.map((i) => `${i.importId} ${i.status}`).join("; ") || "none"}.`,
      `Reports: ${recentReports.map((r) => `${r.reportId} (${r.year}) ${r.status}`).join("; ") || "none"}.`,
    ]
      .filter(Boolean)
      .join("\n");
    return {
      content: [{ type: "text", text }],
      structuredContent: {
        month: chosen.month,
        monthLabel: label,
        kpis,
        monthly,
        latestOrders,
        draft: draft ? { customer: draft.customer, lines: draft.lines } : null,
        imports: recentImports,
        reports: recentReports,
      },
    };
  },
});

export const dashboardTools = [showSalesDashboardTool, getSalesKpisTool];
