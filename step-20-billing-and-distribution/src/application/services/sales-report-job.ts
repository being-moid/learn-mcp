import type { Membership } from "../../domain/entities/membership";
import type { MembershipReader } from "../../domain/ports/persistence/membership-reader";
import type { ReportRepository } from "../../domain/ports/persistence/report-repository";
import {
  APPROVAL_TIMEOUT,
  AWAITING_CONFIRMATION,
  CONFIRM_ABOVE_MONTHS,
  REPORT_PAGE,
  summarize,
  totalsOf,
  type PartialTotals,
  type ReportParams,
} from "../../domain/reports";

// The generate_sales_report job (step 13), as named steps. Cloudflare
// Workflows runs it (infrastructure/workflows): each step's result is saved,
// so after a crash, a retry or a redeploy the run resumes at the first step
// that hadn't finished, and finished steps aren't run again.
//
//   record the report       insert the reports row        idempotent: ON CONFLICT DO NOTHING
//   (over 12 months: wait for the starter to confirm the size, step 14; the
//    MCP task shows input_required meanwhile)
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
  /** The run-time plan check before publishing (step 20); absent means no check. */
  planAllowsReport?(organizationId: string): Promise<{ allowed: true } | { allowed: false; reason: string }>;
}

const isAdmin = (m: Membership | null) => m !== null && (m.role.builtin === "owner" || m.role.builtin === "admin");

export async function runSalesReport(params: ReportParams, step: StepRunner, deps: SalesReportDependencies): Promise<"published" | "refused"> {
  const { envelope, reportId, year, from, to } = params;
  const reports = await deps.repositoryFor(envelope.orgId);

  await step.do("record the report", () => reports.create(reportId, envelope.userId, year));

  const months = monthsBetween(from, to);
  if (months > CONFIRM_ABOVE_MONTHS) {
    await step.do("ask to confirm the size", () => reports.setStep(reportId, AWAITING_CONFIRMATION));
    let answer: { confirm?: unknown; userId?: unknown };
    try {
      answer = (await step.waitForEvent<{ confirm?: unknown; userId?: unknown }>("wait for confirmation", { type: "confirmation", timeout: "1 day" })).payload;
    } catch {
      await step.do("refuse: not confirmed", () => reports.refuse(reportId, "Nobody confirmed the report's size within a day."));
      return "refused";
    }
    const go = await step.do("check the confirmation", async () => {
      // Authority at run time: the user may have been removed while the
      // task waited. Only the starter may answer, and only while still a member.
      if (answer.userId !== envelope.userId) {
        await reports.refuse(reportId, "The size was answered by someone other than the person who started the report.");
        return false;
      }
      if (!(await deps.memberships.find(envelope.userId, envelope.orgId))) {
        await reports.refuse(reportId, "The person who started this report was removed from the company while it waited for confirmation, so it was cancelled.");
        return false;
      }
      if (answer.confirm !== true) {
        await reports.refuse(reportId, "You chose not to build a report this large.");
        return false;
      }
      await reports.setStep(reportId, "confirmed");
      return true;
    });
    if (!go) return "refused";
  }

  const pages: PartialTotals[] = [];
  let after = 0;
  for (let n = 1; ; n++) {
    const page = await step.do(`read orders page ${n}`, async () => {
      await reports.setStep(reportId, `reading orders (page ${n})`);
      const lines = await reports.linesPage(from, to, after, REPORT_PAGE);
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
    // The company's plan as it is now: a report queued before a cancellation
    // isn't published on a plan the company no longer has (step 20).
    const plan = (await deps.planAllowsReport?.(envelope.orgId)) ?? { allowed: true };
    if (!plan.allowed) {
      await reports.refuse(reportId, plan.reason);
      return "refused";
    }
    await reports.publish(reportId, approverId);
    return "published";
  });
}

/** Calendar months touched by [from, to): 2026-01-01..2027-01-01 is 12. */
function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number);
  const last = new Date(Date.parse(`${to}T00:00:00Z`) - 86_400_000);
  return (last.getUTCFullYear() - fy) * 12 + (last.getUTCMonth() + 1 - fm) + 1;
}
