import type { ReportRepository } from "../../../domain/ports/persistence/report-repository";
import type { ReportLine, ReportRecord, ReportSummary } from "../../../domain/reports";
import type { TenantDatabase } from "./tenant-database";

// reports (Neon migration 0014) and the order lines a report is built from,
// in the company's own database as the router picks it, through forTenant
// under row-level security. Every write is safe to repeat: the Workflow
// retries a failed step, so a step may run its SQL twice.
export class SqlReportRepository implements ReportRepository {
  constructor(
    private readonly db: TenantDatabase,
    private readonly organizationId: string,
  ) {}

  create(reportId: string, userId: string, year: number): Promise<void> {
    return this.db.forTenant(this.organizationId, async (query) => {
      await query(`INSERT INTO reports (org_id, report_id, user_id, year) VALUES ($1, $2, $3, $4) ON CONFLICT (org_id, report_id) DO NOTHING`, [
        this.organizationId,
        reportId,
        userId,
        year,
      ]);
    });
  }

  recent(limit: number): Promise<Array<{ reportId: string; year: number; status: ReportRecord["status"]; currentStep: string; createdAt: string }>> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const rows = await query(`SELECT report_id, year, status, current_step, created_at FROM reports WHERE org_id = $1 ORDER BY created_at DESC LIMIT $2`, [this.organizationId, limit]);
      return rows.map((r) => ({
        reportId: String(r.report_id),
        year: Number(r.year),
        status: r.status as ReportRecord["status"],
        currentStep: String(r.current_step),
        createdAt: new Date(r.created_at as string).toISOString(),
      }));
    });
  }

  find(reportId: string): Promise<ReportRecord | null> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const [r] = await query(
        `SELECT report_id, user_id, year, status, current_step, summary, approved_by, refused_reason, created_at, updated_at FROM reports WHERE org_id = $1 AND report_id = $2`,
        [this.organizationId, reportId],
      );
      return r
        ? {
            reportId: String(r.report_id),
            userId: String(r.user_id),
            year: Number(r.year),
            status: r.status as ReportRecord["status"],
            currentStep: String(r.current_step),
            summary: (r.summary as ReportSummary | null) ?? null,
            approvedBy: r.approved_by === null ? null : String(r.approved_by),
            refusedReason: r.refused_reason === null ? null : String(r.refused_reason),
            createdAt: new Date(r.created_at as string).toISOString(),
            updatedAt: new Date(r.updated_at as string).toISOString(),
          }
        : null;
    });
  }

  setStep(reportId: string, step: string): Promise<void> {
    return this.update(reportId, "current_step = $3", [step]);
  }

  linesPage(from: string, to: string, afterOrderId: number, limit: number): Promise<ReportLine[]> {
    return this.db.forTenant(this.organizationId, async (query) => {
      // Whole orders only: pick the next `limit` orders, then all their lines.
      const rows = await query(
        `WITH page AS (
           SELECT order_id, order_date, customer_id FROM orders
           WHERE org_id = $1 AND order_date >= $2::date AND order_date < $3::date AND order_id > $4
           ORDER BY order_id LIMIT $5)
         SELECT pg.order_id, pg.order_date::text AS order_date, cu.name AS customer, p.name AS product, i.quantity * i.unit_price AS revenue
         FROM page pg
         JOIN order_items i ON i.org_id = $1 AND i.order_id = pg.order_id
         JOIN customers cu ON cu.org_id = $1 AND cu.customer_id = pg.customer_id
         JOIN products p ON p.org_id = $1 AND p.product_id = i.product_id
         ORDER BY pg.order_id`,
        [this.organizationId, from, to, afterOrderId, limit],
      );
      return rows.map((r) => ({ orderId: Number(r.order_id), orderDate: String(r.order_date), customer: String(r.customer), product: String(r.product), revenue: Number(r.revenue) }));
    });
  }

  saveSummary(reportId: string, summary: ReportSummary): Promise<void> {
    return this.update(reportId, "summary = $3::jsonb, status = 'awaiting_approval', current_step = 'waiting for approval'", [JSON.stringify(summary)], "status = 'running'");
  }

  publish(reportId: string, approverId: string): Promise<void> {
    return this.update(reportId, "status = 'published', approved_by = $3, current_step = 'published'", [approverId], "status = 'awaiting_approval'");
  }

  refuse(reportId: string, reason: string): Promise<void> {
    return this.update(reportId, "status = 'refused', refused_reason = $3, current_step = 'refused'", [reason.slice(0, 300)], "status IN ('running', 'awaiting_approval')");
  }

  private update(reportId: string, set: string, params: unknown[], only = "true"): Promise<void> {
    return this.db.forTenant(this.organizationId, async (query) => {
      // `set` and `only` are fixed strings from the methods above, never input.
      await query(`UPDATE reports SET ${set}, updated_at = now() WHERE org_id = $1 AND report_id = $2 AND ${only}`, [this.organizationId, reportId, ...params]);
    });
  }
}
