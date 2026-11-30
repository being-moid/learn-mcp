import type { TenantEnvelope } from "./tenant";

// Sales reports built by the generate_sales_report Workflow (step 13).
//
// The Workflow reads a year of order lines in pages. Each page step returns
// only its partial totals (a few hundred bytes, whatever the page size), so
// what the Workflow saves per step stays small; the totals are merged in a
// later step. These functions are pure, so the same page always gives the
// same totals: a retried step can't change the report.

export interface ReportParams {
  envelope: TenantEnvelope;
  reportId: string;
  /** The year it starts in (what reports.year records). */
  year: number;
  /** The period: from this day (inclusive) to that day (exclusive), YYYY-MM-DD. */
  from: string;
  to: string;
}

/** A calendar year as a period. */
export function yearPeriod(year: number): { from: string; to: string } {
  return { from: `${year}-01-01`, to: `${year + 1}-01-01` };
}

/** Months from "YYYY-MM" to "YYYY-MM", both included, as a period; and how many months that is. */
export function monthsPeriod(fromMonth: string, toMonth: string): { from: string; to: string; months: number } {
  const [fy, fm] = fromMonth.split("-").map(Number);
  const [ty, tm] = toMonth.split("-").map(Number);
  const months = (ty - fy) * 12 + (tm - fm) + 1;
  const end = new Date(Date.UTC(ty, tm, 1)); // the first day after the last month
  return { from: `${fromMonth}-01`, to: end.toISOString().slice(0, 10), months };
}

/** Reports longer than this ask the user to confirm first (step 14). */
export const CONFIRM_ABOVE_MONTHS = 12;
/** The report's current_step while it waits for that answer; the task shows it as input_required. */
export const AWAITING_CONFIRMATION = "waiting for you to confirm the report's size";

export interface ReportLine {
  orderId: number;
  orderDate: string;
  customer: string;
  product: string;
  revenue: number;
}

export interface PartialTotals {
  orders: number[];
  revenue: number;
  byMonth: Record<string, { orders: number; revenue: number }>;
  byProduct: Record<string, number>;
  byCustomer: Record<string, number>;
}

export interface ReportSummary {
  year: number;
  orders: number;
  revenue: number;
  byMonth: Array<{ month: string; orders: number; revenue: number }>;
  topProducts: Array<{ product: string; revenue: number }>;
  topCustomers: Array<{ customer: string; revenue: number }>;
}

export type ReportStatus = "running" | "awaiting_approval" | "published" | "refused";

export interface ReportRecord {
  reportId: string;
  userId: string;
  year: number;
  status: ReportStatus;
  currentStep: string;
  summary: ReportSummary | null;
  approvedBy: string | null;
  refusedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export const REPORT_PAGE = 200; // orders per page step
export const APPROVAL_TIMEOUT = "7 days";

const round2 = (n: number) => Math.round(n * 100) / 100;

export function newReportId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return `rep_${[...bytes].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("")}`;
}

/** One page's lines as partial totals. Orders are kept as IDs so a merge never counts one twice. */
export function totalsOf(lines: ReportLine[]): PartialTotals {
  const t: PartialTotals = { orders: [], revenue: 0, byMonth: {}, byProduct: {}, byCustomer: {} };
  const seen = new Set<number>();
  for (const l of lines) {
    const month = l.orderDate.slice(0, 7);
    const m = (t.byMonth[month] ??= { orders: 0, revenue: 0 });
    if (!seen.has(l.orderId)) {
      seen.add(l.orderId);
      t.orders.push(l.orderId);
      m.orders++;
    }
    m.revenue = round2(m.revenue + l.revenue);
    t.revenue = round2(t.revenue + l.revenue);
    t.byProduct[l.product] = round2((t.byProduct[l.product] ?? 0) + l.revenue);
    t.byCustomer[l.customer] = round2((t.byCustomer[l.customer] ?? 0) + l.revenue);
  }
  return t;
}

/** The pages' totals merged into the report. Pages split on whole orders, so an order is in one page only. */
export function summarize(year: number, pages: PartialTotals[]): ReportSummary {
  const byMonth: Record<string, { orders: number; revenue: number }> = {};
  const byProduct: Record<string, number> = {};
  const byCustomer: Record<string, number> = {};
  let orders = 0;
  let revenue = 0;
  for (const p of pages) {
    orders += p.orders.length;
    revenue = round2(revenue + p.revenue);
    for (const [k, v] of Object.entries(p.byMonth)) {
      const m = (byMonth[k] ??= { orders: 0, revenue: 0 });
      m.orders += v.orders;
      m.revenue = round2(m.revenue + v.revenue);
    }
    for (const [k, v] of Object.entries(p.byProduct)) byProduct[k] = round2((byProduct[k] ?? 0) + v);
    for (const [k, v] of Object.entries(p.byCustomer)) byCustomer[k] = round2((byCustomer[k] ?? 0) + v);
  }
  const top = (r: Record<string, number>) => Object.entries(r).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
  return {
    year,
    orders,
    revenue,
    byMonth: Object.entries(byMonth).sort(([a], [b]) => a.localeCompare(b)).map(([month, v]) => ({ month, ...v })),
    topProducts: top(byProduct).map(([product, revenue]) => ({ product, revenue })),
    topCustomers: top(byCustomer).map(([customer, revenue]) => ({ customer, revenue })),
  };
}
