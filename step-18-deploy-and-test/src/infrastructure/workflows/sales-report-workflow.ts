import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { runSalesReport } from "../../application/services/sales-report-job";
import type { ReportParams } from "../../domain/reports";
import { parseTenantEnvelope } from "../../domain/tenant";
import { selectReportDependencies } from "../../composition";

// The Cloudflare Workflow behind start_sales_report (step 13). It's part of
// this Worker (bound as SALES_REPORT in wrangler.jsonc), so the MCP tools
// start it and look it up. The steps live in sales-report-job.ts; this class
// hands them Cloudflare's durable `step`, and checks the params, which come
// from storage like any queue message: the tenant envelope is re-read, never
// trusted as it is.
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep): Promise<string> {
    const envelope = parseTenantEnvelope(event.payload.envelope);
    const { reportId, year, from, to } = event.payload;
    return runSalesReport(
      { envelope, reportId, year, from, to },
      {
        do: (name, run) => step.do(name, run as never) as never,
        waitForEvent: (name, options) => step.waitForEvent(name, options as never) as never,
      },
      selectReportDependencies(),
    );
  }
}
