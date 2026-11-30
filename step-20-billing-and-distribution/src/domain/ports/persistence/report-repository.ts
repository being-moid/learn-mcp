import type { ReportLine, ReportRecord, ReportSummary } from "../../reports";

/** One company's reports and the order lines they're built from (built for that company only). */
export interface ReportRepository {
  /** Records a new report run (doing nothing if it's already recorded, so a retry is harmless). */
  create(reportId: string, userId: string, year: number): Promise<void>;
  find(reportId: string): Promise<ReportRecord | null>;
  /** The company's most recent reports, newest first, without their summaries (the dashboard, step 19). */
  recent(limit: number): Promise<Array<{ reportId: string; year: number; status: ReportRecord["status"]; currentStep: string; createdAt: string }>>;
  setStep(reportId: string, step: string): Promise<void>;
  /** The lines of up to `limit` whole orders in [from, to) with an ID above `afterOrderId`, by order ID. */
  linesPage(from: string, to: string, afterOrderId: number, limit: number): Promise<ReportLine[]>;
  /** Saves the summary and moves the report to awaiting_approval. */
  saveSummary(reportId: string, summary: ReportSummary): Promise<void>;
  publish(reportId: string, approverId: string): Promise<void>;
  refuse(reportId: string, reason: string): Promise<void>;
}
