// The dashboard's headline numbers (step 19), worked out from the company's
// monthly totals (get_sales_summary grouped by month). Pure functions, so
// the figures the KPI cards show are tested on their own.

export interface MonthTotal {
  /** "YYYY-MM". */
  key: string;
  orders: number;
  revenue: number;
}

export interface Kpi {
  id: "revenue" | "orders" | "average_order" | "year_to_date";
  label: string;
  value: number;
  format: "money" | "count";
  /** Percentage change against the previous month (one decimal), or null when that month had none. */
  change: number | null;
  hint: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const pct = (now: number, before: number) => (before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);

/** "2026-11" -> "November 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** The month before "YYYY-MM". */
export function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y! - 1}-12` : `${y}-${String(m! - 1).padStart(2, "0")}`;
}

/**
 * Which month the cards describe: the one asked for; otherwise the current
 * month if it has orders yet, else the latest month that does (so on the 1st
 * the cards show last month rather than zeros). `defaulted` says it was chosen.
 */
export function chooseMonth(totals: MonthTotal[], today: string, requested?: string): { month: string; defaulted: boolean } {
  if (requested) return { month: requested, defaulted: false };
  const current = today.slice(0, 7);
  if (totals.some((t) => t.key === current && t.orders > 0)) return { month: current, defaulted: false };
  const latest = totals.filter((t) => t.orders > 0 && t.key <= current).map((t) => t.key).sort().at(-1);
  return { month: latest ?? current, defaulted: latest !== undefined && latest !== current };
}

/** Revenue, orders, average order and revenue year to date for `month`, with changes against the month before. */
export function salesKpis(totals: MonthTotal[], month: string): Kpi[] {
  const find = (key: string) => totals.find((t) => t.key === key) ?? { key, orders: 0, revenue: 0 };
  const now = find(month);
  const before = find(previousMonth(month));
  const aov = (t: MonthTotal) => (t.orders ? round2(t.revenue / t.orders) : 0);
  const year = month.slice(0, 4);
  const ytd = (upTo: string) => round2(totals.filter((t) => t.key.startsWith(year) && t.key <= upTo).reduce((sum, t) => sum + t.revenue, 0));
  const vs = `vs ${monthLabel(before.key).split(" ")[0]}`;
  return [
    { id: "revenue", label: "Revenue", value: round2(now.revenue), format: "money", change: pct(now.revenue, before.revenue), hint: vs },
    { id: "orders", label: "Orders", value: now.orders, format: "count", change: pct(now.orders, before.orders), hint: vs },
    { id: "average_order", label: "Average order", value: aov(now), format: "money", change: pct(aov(now), aov(before)), hint: vs },
    {
      id: "year_to_date",
      label: `Revenue ${year} to date`,
      value: ytd(month),
      format: "money",
      change: month.endsWith("-01") ? null : pct(ytd(month), ytd(previousMonth(month))),
      hint: "vs a month earlier",
    },
  ];
}
