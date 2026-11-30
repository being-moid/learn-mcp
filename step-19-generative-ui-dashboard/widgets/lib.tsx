import type { ReactNode } from "react";
import { money } from "./shared";

// The widget library (step 19): five small building blocks every widget is
// made of, so the model composes a dashboard from a few predictable parts and
// they all look the same. Each takes plain data (no fetching, no host calls)
// and takes its colours, fonts and radii from the host's theme (widget.css).
//
//   KpiCards    headline numbers with the change against a previous period
//   DataTable   rows and columns, numbers right-aligned, an empty message
//   BarChart    one bar per label, the value at the end (plain SVG)
//   Field       a labelled form input (the order form)
//   ReportView  a sales report: KPIs, months as a chart, top products and customers
//
// Plus Section, the titled block a dashboard is laid out in.

export type Format = "money" | "count" | "text" | "percent";

export function format(value: unknown, as: Format = "text"): string {
  if (value === null || value === undefined || value === "") return "–";
  if (as === "money") return money(Number(value));
  if (as === "count") return Number(value).toLocaleString("en-US");
  if (as === "percent") return `${Number(value) > 0 ? "+" : ""}${Number(value).toFixed(1)}%`;
  return String(value);
}

export interface Kpi {
  id: string;
  label: string;
  value: number;
  format: "money" | "count";
  /** Percentage change against the previous period; null when there's nothing to compare. */
  change?: number | null;
  /** What the change compares with, e.g. "vs October". */
  hint?: string;
}

export function KpiCards({ kpis }: { kpis: Kpi[] }) {
  return (
    <div className="kpis" role="list">
      {kpis.map((k) => (
        <div className="kpi" role="listitem" key={k.id}>
          <div className="kpi-label">{k.label}</div>
          <div className="kpi-value">{format(k.value, k.format)}</div>
          {k.change !== undefined && (
            <div className={`kpi-change ${k.change === null ? "" : k.change >= 0 ? "up" : "down"}`}>
              {k.change === null ? "no earlier figure" : `${k.change >= 0 ? "▲" : "▼"} ${format(Math.abs(k.change), "count")}%`}
              {k.hint && <span className="muted"> {k.hint}</span>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export interface Column {
  key: string;
  label: string;
  format?: Format;
}

export function DataTable({ columns, rows, empty = "Nothing to show.", caption }: { columns: Column[]; rows: Array<Record<string, unknown>>; empty?: string; caption?: string }) {
  if (rows.length === 0) return <p className="muted">{empty}</p>;
  const numeric = (c: Column) => c.format === "money" || c.format === "count" || c.format === "percent";
  return (
    <table>
      {caption && <caption className="sr-only">{caption}</caption>}
      <thead>
        <tr>
          {columns.map((c) => (
            <th scope="col" key={c.key} className={numeric(c) ? "num" : undefined}>
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {columns.map((c) => (
              <td key={c.key} className={numeric(c) ? "num" : undefined}>
                {format(r[c.key], c.format)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const W = 560;
const BAR = 20;
const LABEL = 150;

export function BarChart({ rows, valueFormat = "money", label }: { rows: Array<{ label: string; value: number }>; valueFormat?: Format; label: string }) {
  if (rows.length === 0) return <p className="muted">No figures for this period.</p>;
  const max = Math.max(...rows.map((r) => r.value), 1);
  const height = rows.length * (BAR + 6);
  return (
    <>
      <svg viewBox={`0 0 ${W} ${height}`} width="100%" role="img" aria-label={label}>
        {rows.map((r, i) => {
          const y = i * (BAR + 6);
          const w = ((W - LABEL - 90) * r.value) / max;
          return (
            <g key={r.label}>
              <text x={LABEL - 6} y={y + BAR / 2 + 4} textAnchor="end" className="axis">
                {r.label.length > 22 ? `${r.label.slice(0, 21)}…` : r.label}
              </text>
              <rect x={LABEL} y={y} width={Math.max(w, 1)} height={BAR} rx={3} className="bar" />
              <text x={LABEL + w + 6} y={y + BAR / 2 + 4} className="axis">
                {format(r.value, valueFormat)}
              </text>
            </g>
          );
        })}
      </svg>
      {/* The same figures for screen readers and copying. */}
      <table className="sr-only" aria-label={`${label}: the figures`}>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <th scope="row">{r.label}</th>
              <td>{format(r.value, valueFormat)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
    </label>
  );
}

export function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="section">
      <div className="row section-head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export interface ReportSummary {
  year?: number;
  orders: number;
  revenue: number;
  byMonth: Array<{ month: string; orders?: number; revenue: number }>;
  topProducts: Array<{ product: string; revenue: number }>;
  topCustomers?: Array<{ customer: string; revenue: number }>;
}

export function ReportView({ title, summary, footer }: { title: string; summary: ReportSummary; footer?: ReactNode }) {
  const kpis: Kpi[] = [
    { id: "revenue", label: "Revenue", value: summary.revenue, format: "money" },
    { id: "orders", label: "Orders", value: summary.orders, format: "count" },
    { id: "aov", label: "Average order", value: summary.orders ? Math.round((summary.revenue / summary.orders) * 100) / 100 : 0, format: "money" },
  ];
  return (
    <div>
      <h2>{title}</h2>
      <KpiCards kpis={kpis} />
      <Section title="Revenue by month">
        <BarChart rows={summary.byMonth.map((m) => ({ label: m.month, value: m.revenue }))} label="Revenue by month" />
      </Section>
      <Section title="Top products">
        <DataTable columns={[{ key: "product", label: "Product" }, { key: "revenue", label: "Revenue", format: "money" }]} rows={summary.topProducts.slice(0, 5)} />
      </Section>
      {summary.topCustomers && (
        <Section title="Top customers">
          <DataTable columns={[{ key: "customer", label: "Customer" }, { key: "revenue", label: "Revenue", format: "money" }]} rows={summary.topCustomers.slice(0, 5)} />
        </Section>
      )}
      {footer && <p className="muted">{footer}</p>}
    </div>
  );
}
