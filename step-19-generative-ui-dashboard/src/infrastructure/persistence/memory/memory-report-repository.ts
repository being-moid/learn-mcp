import type { ReportRepository } from "../../../domain/ports/persistence/report-repository";
import type { ReportLine, ReportRecord, ReportSummary } from "../../../domain/reports";

// Stands in for reports and the order lines in the Workers-runtime tests
// (DATABASE_FOR_TESTS=memory): five orders in 2026, keyed by company.
// Test-only: it keeps rows in memory.

const LINES: ReportLine[] = [
  { orderId: 1, orderDate: "2026-01-10", customer: "Corner Market", product: "Olive Oil 1L", revenue: 38.97 },
  { orderId: 1, orderDate: "2026-01-10", customer: "Corner Market", product: "Kettle Chips 150g", revenue: 7 },
  { orderId: 2, orderDate: "2026-02-03", customer: "Old Town Grocer", product: "Olive Oil 1L", revenue: 12.99 },
  { orderId: 3, orderDate: "2026-02-20", customer: "Corner Market", product: "Kettle Chips 150g", revenue: 17.5 },
  { orderId: 4, orderDate: "2026-03-01", customer: "Bluebonnet Grocers", product: "Olive Oil 1L", revenue: 25.98 },
  { orderId: 5, orderDate: "2025-12-30", customer: "Bluebonnet Grocers", product: "Olive Oil 1L", revenue: 99 },
];
const reports = new Map<string, ReportRecord>();

export class MemoryReportRepository implements ReportRepository {
  constructor(private readonly organizationId: string) {}

  private key(id: string) {
    return `${this.organizationId}/${id}`;
  }

  async create(reportId: string, userId: string, year: number): Promise<void> {
    if (reports.has(this.key(reportId))) return;
    const now = new Date().toISOString();
    reports.set(this.key(reportId), { reportId, userId, year, status: "running", currentStep: "starting", summary: null, approvedBy: null, refusedReason: null, createdAt: now, updatedAt: now });
  }

  async recent(limit: number) {
    return [...reports.entries()]
      .filter(([key]) => key.startsWith(`${this.organizationId}/`))
      .reverse()
      .slice(0, limit)
      .map(([, r]) => ({ reportId: r.reportId, year: r.year, status: r.status, currentStep: r.currentStep, createdAt: r.createdAt }));
  }

  async find(reportId: string): Promise<ReportRecord | null> {
    const r = reports.get(this.key(reportId));
    return r ? { ...r } : null;
  }

  async setStep(reportId: string, step: string): Promise<void> {
    const r = reports.get(this.key(reportId));
    if (r) Object.assign(r, { currentStep: step, updatedAt: new Date().toISOString() });
  }

  async linesPage(from: string, to: string, afterOrderId: number, limit: number): Promise<ReportLine[]> {
    const ids = [...new Set(LINES.filter((l) => l.orderDate >= from && l.orderDate < to && l.orderId > afterOrderId).map((l) => l.orderId))].sort((a, b) => a - b).slice(0, limit);
    return LINES.filter((l) => ids.includes(l.orderId));
  }

  async saveSummary(reportId: string, summary: ReportSummary): Promise<void> {
    const r = reports.get(this.key(reportId));
    if (r?.status === "running") Object.assign(r, { summary, status: "awaiting_approval", currentStep: "waiting for approval" });
  }

  async publish(reportId: string, approverId: string): Promise<void> {
    const r = reports.get(this.key(reportId));
    if (r?.status === "awaiting_approval") Object.assign(r, { status: "published", approvedBy: approverId, currentStep: "published" });
  }

  async refuse(reportId: string, reason: string): Promise<void> {
    const r = reports.get(this.key(reportId));
    if (r && (r.status === "running" || r.status === "awaiting_approval")) Object.assign(r, { status: "refused", refusedReason: reason, currentStep: "refused" });
  }
}
