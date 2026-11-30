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
  year: number;
}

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
