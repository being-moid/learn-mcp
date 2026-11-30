import { money, Status, useTool } from "./shared";

// SalesChart: renders get_sales_summary's result as a bar chart (plain SVG,
// no chart library, so the bundle stays small) with the grand total above
// it, and the same figures in a table for screen readers and copying.

interface Summary {
  groupBy: "month" | "product" | "customer";
  rows: Array<{ key: string; orders: number; units: number; revenue: number }>;
  groups: number;
  total: { orders: number; units: number; revenue: number };
}

const W = 560;
const BAR = 22;
const LABEL = 150;

function SalesChart() {
  const { data, error } = useTool<Summary>("SalesChart");
  if (!data) return <Status error={error} waiting="Loading the sales summary…" />;
  if (data.rows.length === 0) return <p className="muted">No sales in this period.</p>;
  const max = Math.max(...data.rows.map((r) => r.revenue), 1);
  const height = data.rows.length * (BAR + 6);
  return (
    <div>
      <h2>
        Revenue by {data.groupBy}: {money(data.total.revenue)} from {data.total.orders} orders
      </h2>
      <svg viewBox={`0 0 ${W} ${height}`} width="100%" role="img" aria-label={`Bar chart of revenue by ${data.groupBy}`}>
        {data.rows.map((r, i) => {
          const y = i * (BAR + 6);
          const w = ((W - LABEL - 80) * r.revenue) / max;
          return (
            <g key={r.key}>
              <text x={LABEL - 6} y={y + BAR / 2 + 4} textAnchor="end" className="axis">
                {r.key.length > 22 ? `${r.key.slice(0, 21)}…` : r.key}
              </text>
              <rect x={LABEL} y={y} width={Math.max(w, 1)} height={BAR} rx={3} className="bar" />
              <text x={LABEL + w + 6} y={y + BAR / 2 + 4} className="axis">
                {money(r.revenue)}
              </text>
            </g>
          );
        })}
      </svg>
      {data.rows.length < data.groups && <p className="muted">Top {data.rows.length} of {data.groups}.</p>}
      <table style={{ position: "absolute", left: -10000 }} aria-label="The same figures">
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.key}</th>
              <td>{r.orders} orders</td>
              <td>{r.units} units</td>
              <td>{money(r.revenue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default SalesChart;
