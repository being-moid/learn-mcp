import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { clientSupportsTasks, taskOf } from "../tasks";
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
  // A report is metered (step 20). When this one would use up the month's
  // last report on the company's plan, the user confirms the cost first:
  // a form stating the share of the limit, or the two-call fallback.
  confirm: async ({ year }, { billing }) => {
    const { left, limit, planName } = await billing.reportsLeft();
    if (left !== 1) return null; // plenty left (no need to ask), or none (the plan check refuses with an upgrade link)
    return {
      summary: `A ${year} sales report uses 1 of the ${limit} reports your company's ${planName} plan includes each month, and it's the last one left this month.`,
      phrase: "REPORT",
    };
  },
  run: async ({ year }, _ctx, { reports, billing }) => {
    await billing.charge("reports");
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
  widget: "report",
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

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "A month as YYYY-MM, e.g. 2026-01.");

// The task-based way to run a report (step 14). A client that supports MCP
// Tasks gets a task handle at once and follows it with tasks/get; any other
// client gets the report ID and follows it with get_report_status (the
// step 13 tools stay as the fallback).
const generateSalesReportTool = defineTool({
  name: "generate_sales_report",
  requires: "sales:read",
  title: "Generate a sales report",
  description:
    "Build the user's company's sales report for a range of months (totals by month, top products and customers), up to 36 months. It runs in the background: " +
    "apps that support MCP tasks track it as a task (with progress, cancellation and the finished report); otherwise it returns a report ID to check with get_report_status. " +
    "Reports over 12 months ask the user to confirm the size first.",
  input: z.object({
    from_month: month.describe("First month included, YYYY-MM."),
    to_month: month.describe("Last month included, YYYY-MM."),
  }),
  // No output schema: the result is a task handle or a plain result (see tool-kit).
  hints: { readOnly: false, destructive: false, idempotent: false },
  widget: "task-status",
  run: async ({ from_month, to_month }, ctx, { reports, billing }) => {
    await billing.charge("reports"); // metered (step 20): refused with an upgrade link past the plan's monthly reports
    const started = await reports.startMonths(from_month, to_month);
    if (clientSupportsTasks(ctx)) {
      // A CreateTaskResult instead of a CallToolResult (resultType "task"), sent
      // only after the report row exists, so tasks/get resolves at once.
      return { resultType: "task", ...taskOf(await reports.get(started.reportId)) } as unknown as CallToolResult;
    }
    const confirm = started.months > 12 ? " It covers more than 12 months, so it will wait for the user to confirm: the fallback can't ask, so prefer a task-capable app or a shorter range." : "";
    return {
      content: [{ type: "text", text: `Started report ${started.reportId} for ${started.months} month(s). Check it with get_report_status.${confirm}` }],
      structuredContent: started,
    };
  },
});

export const reportTools = [startSalesReportTool, getReportStatusTool, approveReportTool, generateSalesReportTool];
