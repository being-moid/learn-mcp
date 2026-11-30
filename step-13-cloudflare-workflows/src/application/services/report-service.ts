import { can, type Membership } from "../../domain/entities/membership";
import { ForbiddenError, GuardrailError, NotFoundError } from "../../domain/errors";
import type { ReportRepository } from "../../domain/ports/persistence/report-repository";
import { newReportId, type ReportParams, type ReportRecord } from "../../domain/reports";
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
    if (!can(this.caller, "sales:read")) throw new ForbiddenError("sales:read");
    const reportId = newReportId();
    // Recorded first, so get_report_status finds it before the run's first step.
    await this.reports.create(reportId, this.caller.userId, year);
    await this.runs.start({ envelope: tenantEnvelope(this.tenant), reportId, year });
    return { reportId, year };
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
