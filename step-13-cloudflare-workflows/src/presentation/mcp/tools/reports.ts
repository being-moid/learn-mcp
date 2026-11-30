import { z } from "zod";
import { defineTool } from "../tool-kit";

// Sales reports built by a Cloudflare Workflow (step 13): start one, check
// on it, approve it. Runs belong to the caller's company.

const reportId = z.string().trim().max(40).describe("The report ID start_sales_report returned, e.g. rep_abc123...");
const report = z.object({
  reportId: z.string(),
  year: z.number(),
  status: z.enum(["running", "awaiting_approval", "published", "refused"]),
  currentStep: z.string(),
  summary: z
    .object({
      year: z.number(),
      orders: z.number(),
      revenue: z.number(),
      byMonth: z.array(z.object({ month: z.string(), orders: z.number(), revenue: z.number() })),
      topProducts: z.array(z.object({ product: z.string(), revenue: z.number() })),
      topCustomers: z.array(z.object({ customer: z.string(), revenue: z.number() })),
    })
    .nullable(),
  approvedBy: z.string().nullable(),
  refusedReason: z.string().nullable(),
  runError: z.string().optional(),
});

const startSalesReportTool = defineTool({
  name: "start_sales_report",
  requires: "sales:read",
  title: "Start a sales report",
  description:
    "Start building the user's company's sales report for a year (totals by month, top products and customers). It runs in the background and returns a report ID straight away: " +
    "tell the user it has started and check it with get_report_status. When it's built, an Owner or Admin approves it with approve_report to publish it.",
  input: z.object({ year: z.number().int().min(2000).max(2100).describe("The calendar year, e.g. 2026.") }),
  output: z.object({ reportId: z.string(), year: z.number() }),
  // Starts a new run each time: not idempotent; it only reads sales data.
  hints: { readOnly: false, destructive: false, idempotent: false },
  run: async ({ year }, _ctx, { reports }) => {
    const started = await reports.start(year);
    return { content: [{ type: "text", text: `Started report ${started.reportId} for ${year}. Check it with get_report_status.` }], structuredContent: started };
  },
});

const getReportStatusTool = defineTool({
  name: "get_report_status",
  requires: "sales:read",
  title: "Check a sales report",
  description:
    "Show a sales report's progress: its current step, whether it's waiting for approval, published or refused (and why), and its summary once built. " +
    "If it's still running, tell the user and offer to check again shortly rather than calling it over and over.",
  input: z.object({ report_id: reportId }),
  output: report,
  hints: { readOnly: true, destructive: false, idempotent: true },
  run: async ({ report_id }, _ctx, { reports }) => {
    const r = await reports.status(report_id);
    const s = r.summary;
    const text =
      `Report ${r.reportId} (${r.year}): ${r.status.replace("_", " ")}, ${r.currentStep}.` +
      (r.refusedReason ? ` Refused: ${r.refusedReason}` : "") +
      (r.runError ? ` The run failed: ${r.runError}` : "") +
      (s ? ` ${s.orders} orders, ${s.revenue.toFixed(2)} revenue; top product ${s.topProducts[0]?.product ?? "none"}, top customer ${s.topCustomers[0]?.customer ?? "none"}.` : "");
    return { content: [{ type: "text", text }], structuredContent: r };
  },
});

const approveReportTool = defineTool({
  name: "approve_report",
  requires: "sales:read",
  title: "Approve a sales report",
  description:
    "Approve a built sales report so it's published (Owners and Admins only). The report must be waiting for approval. Publishing happens a moment later; check with get_report_status. Confirm with the user first.",
  input: z.object({ report_id: reportId }),
  output: z.object({ reportId: z.string(), approved: z.boolean() }),
  hints: { readOnly: false, destructive: false, idempotent: true },
  run: async ({ report_id }, _ctx, { reports }) => {
    await reports.approve(report_id);
    return { content: [{ type: "text", text: `Approved report ${report_id}; it will be published in a moment.` }], structuredContent: { reportId: report_id, approved: true } };
  },
});

export const reportTools = [startSalesReportTool, getReportStatusTool, approveReportTool];
