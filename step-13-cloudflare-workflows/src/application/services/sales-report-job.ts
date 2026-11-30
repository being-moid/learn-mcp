import type { Membership } from "../../domain/entities/membership";
import type { MembershipReader } from "../../domain/ports/persistence/membership-reader";
import type { ReportRepository } from "../../domain/ports/persistence/report-repository";
import { APPROVAL_TIMEOUT, REPORT_PAGE, summarize, totalsOf, type PartialTotals, type ReportParams } from "../../domain/reports";

// The generate_sales_report job (step 13), as named steps. Cloudflare
// Workflows runs it (infrastructure/workflows): each step's result is saved,
// so after a crash, a retry or a redeploy the run resumes at the first step
// that hadn't finished, and finished steps aren't run again.
//
//   record the report       insert the reports row        idempotent: ON CONFLICT DO NOTHING
//   read orders page N      one page's partial totals     read-only: same page, same totals
//   compute totals          merge the pages               pure
//   save report             summary + awaiting_approval   idempotent: only from 'running'
//   (wait for approval)     step.waitForEvent, up to 7 days; the run sleeps, using no CPU
//   publish                 re-check both people, then publish or refuse
//
// Each step reaches the database through the tenant router for the run's
// company, taken from the tenant envelope in the run's params.

export interface StepRunner {
  do<T>(name: string, run: () => Promise<T>): Promise<T>;
  waitForEvent<T>(name: string, options: { type: string; timeout: string }): Promise<{ payload: T }>;
}

export interface SalesReportDependencies {
  repositoryFor(organizationId: string): Promise<ReportRepository>;
  memberships: MembershipReader;
}

const isAdmin = (m: Membership | null) => m !== null && (m.role.builtin === "owner" || m.role.builtin === "admin");

export async function runSalesReport(params: ReportParams, step: StepRunner, deps: SalesReportDependencies): Promise<"published" | "refused"> {
  const { envelope, reportId, year } = params;
  const reports = await deps.repositoryFor(envelope.orgId);

  await step.do("record the report", () => reports.create(reportId, envelope.userId, year));

  const pages: PartialTotals[] = [];
  let after = 0;
  for (let n = 1; ; n++) {
    const page = await step.do(`read orders page ${n}`, async () => {
      await reports.setStep(reportId, `reading orders (page ${n})`);
      const lines = await reports.linesPage(year, after, REPORT_PAGE);
      // Only the page's totals are saved, never its rows: small and fixed in size.
      return { totals: totalsOf(lines), last: lines.length ? Math.max(...lines.map((l) => l.orderId)) : null };
    });
    if (page.last === null) break;
    pages.push(page.totals);
    after = page.last;
  }

  const summary = await step.do("compute totals", async () => summarize(year, pages));
  await step.do("save report", () => reports.saveSummary(reportId, summary));

  let approverId: string;
  try {
    const event = await step.waitForEvent<{ approverId?: unknown }>("wait for approval", { type: "approval", timeout: APPROVAL_TIMEOUT });
    if (typeof event.payload?.approverId !== "string") throw new Error("approval without an approver");
    approverId = event.payload.approverId;
  } catch {
    await step.do("refuse: not approved", () => reports.refuse(reportId, `No admin approved the report within ${APPROVAL_TIMEOUT}.`));
    return "refused";
  }

  return step.do("publish", async () => {
    // Authority at run time: the approval may be minutes or days old. Right
    // before publishing, the approver must still be an admin of the company,
    // and the person who started the report must still be a member.
    const approver = await deps.memberships.find(approverId, envelope.orgId);
    if (!isAdmin(approver)) {
      await reports.refuse(reportId, "The person who approved the report is no longer an admin of the company, so it wasn't published.");
      return "refused";
    }
    if (!(await deps.memberships.find(envelope.userId, envelope.orgId))) {
      await reports.refuse(reportId, "The person who started the report is no longer a member of the company, so it wasn't published.");
      return "refused";
    }
    await reports.publish(reportId, approverId);
    return "published";
  });
}
