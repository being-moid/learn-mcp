import { can, type Membership } from "../../domain/entities/membership";
import { ForbiddenError, GuardrailError, NotFoundError } from "../../domain/errors";
import type { ReportRepository } from "../../domain/ports/persistence/report-repository";
import { AWAITING_CONFIRMATION, monthsPeriod, newReportId, yearPeriod, type ReportParams, type ReportRecord } from "../../domain/reports";
import { tenantEnvelope, type TenantContext } from "../../domain/tenant";

// Starting, checking and approving sales reports (step 13), for the caller's
// company. The repository is built for that company, so another company's
// report is simply not found. Starting answers at once with the run ID; the
// Workflow does the work.

/** The Workflow binding, as far as the tools need it. */
export interface ReportRuns {
  start(params: ReportParams): Promise<void>;
  /** The run's own status from Workflows (for an error the report row can't show). */
  status(reportId: string): Promise<{ status: string; error?: string } | null>;
  approve(reportId: string, approverId: string): Promise<void>;
  /** The starter's answer to the size question (step 14). */
  confirm(reportId: string, answer: { confirm: boolean; userId: string }): Promise<void>;
  /** Stops the run for good (Workflows terminate). */
  terminate(reportId: string): Promise<void>;
}

export class ReportService {
  constructor(
    private readonly reports: ReportRepository,
    private readonly runs: ReportRuns,
    private readonly tenant: TenantContext,
  ) {}

  private get caller(): Membership {
    return this.tenant.membership;
  }

  async start(year: number): Promise<{ reportId: string; year: number }> {
    const { reportId } = await this.startPeriod(year, yearPeriod(year));
    return { reportId, year };
  }

  /** A report for months fromMonth..toMonth ("YYYY-MM"), up to 36 months (step 14). */
  async startMonths(fromMonth: string, toMonth: string): Promise<{ reportId: string; months: number }> {
    const period = monthsPeriod(fromMonth, toMonth);
    if (period.months < 1) throw new GuardrailError(`to_month (${toMonth}) is before from_month (${fromMonth}).`);
    if (period.months > 36) throw new GuardrailError(`That's ${period.months} months; a report covers at most 36.`);
    const { reportId } = await this.startPeriod(Number(fromMonth.slice(0, 4)), period);
    return { reportId, months: period.months };
  }

  private async startPeriod(year: number, period: { from: string; to: string }): Promise<{ reportId: string }> {
    if (!can(this.caller, "sales:read")) throw new ForbiddenError("sales:read");
    const reportId = newReportId();
    // Recorded first, so get_report_status (and tasks/get) find it before the run's first step.
    await this.reports.create(reportId, this.caller.userId, year);
    await this.runs.start({ envelope: tenantEnvelope(this.tenant), reportId, year, from: period.from, to: period.to });
    return { reportId };
  }

  /** The company's most recent reports, newest first (the dashboard, step 19). */
  async recent(limit = 3) {
    if (!can(this.caller, "sales:read")) throw new ForbiddenError("sales:read");
    return this.reports.recent(limit);
  }

  /** The report and its run's own status, for this company only (tasks/get). */
  async get(reportId: string): Promise<ReportRecord & { run: { status: string; error?: string } | null }> {
    if (!can(this.caller, "sales:read")) throw new ForbiddenError("sales:read");
    const report = await this.find(reportId);
    return { ...report, run: await this.runs.status(reportId).catch(() => null) };
  }

  /** The starter's answer to the size question; only the starter may give it (tasks/update). */
  async confirmSize(reportId: string, confirm: boolean): Promise<void> {
    const report = await this.find(reportId);
    if (report.userId !== this.caller.userId) throw new GuardrailError("Only the person who started this report can answer its question.");
    if (report.status !== "running" || report.currentStep !== AWAITING_CONFIRMATION) return; // not waiting: ignore, as the spec says
    await this.runs.confirm(reportId, { confirm, userId: this.caller.userId });
  }

  /** Cancels a report of this company (tasks/cancel): terminates its Workflow run. */
  async cancel(reportId: string): Promise<void> {
    if (!can(this.caller, "sales:read")) throw new ForbiddenError("sales:read");
    const report = await this.find(reportId);
    if (report.status !== "running" && report.status !== "awaiting_approval") return; // already finished
    await this.runs.terminate(reportId).catch(() => {}); // a run that already ended can't be terminated
    await this.reports.refuse(reportId, "Cancelled by the user.");
  }

  async status(reportId: string): Promise<ReportRecord & { runError?: string }> {
    if (!can(this.caller, "sales:read")) throw new ForbiddenError("sales:read");
    const report = await this.find(reportId);
    if (report.status === "running") {
      const run = await this.runs.status(reportId).catch(() => null);
      if (run?.status === "errored" || run?.status === "terminated") return { ...report, runError: run.error ?? `The run ${run.status}.` };
    }
    return report;
  }

  /** Admins (Owner or Admin role) only; the Workflow re-checks right before publishing. */
  async approve(reportId: string): Promise<ReportRecord> {
    if (this.caller.role.builtin !== "owner" && this.caller.role.builtin !== "admin") {
      throw new GuardrailError("Only an Owner or Admin of your company can approve a report. Ask one of them.");
    }
    const report = await this.find(reportId);
    if (report.status !== "awaiting_approval") throw new GuardrailError(`The report is ${report.status.replace("_", " ")}, not waiting for approval.`);
    await this.runs.approve(reportId, this.caller.userId);
    return report;
  }

  private async find(reportId: string): Promise<ReportRecord> {
    const notFound = () => new NotFoundError(`No report ${reportId} in your company. Check the ID start_sales_report gave.`);
    if (!/^rep_[a-z0-9]{8,32}$/.test(reportId)) throw notFound();
    const report = await this.reports.find(reportId);
    if (!report) throw notFound();
    return report;
  }
}
