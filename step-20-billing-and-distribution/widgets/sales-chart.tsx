import { BarChart, KpiCards } from "./lib";
import { Status, useTool } from "./shared";

// SalesChart: get_sales_summary's result as the period's totals (KpiCards)
// over a bar chart (BarChart), both from the widget library.

interface Summary {
  groupBy: "month" | "product" | "customer";
  rows: Array<{ key: string; orders: number; units: number; revenue: number }>;
  groups: number;
  total: { orders: number; units: number; revenue: number };
}

function SalesChart() {
  const { data, error } = useTool<Summary>("SalesChart");
  if (!data) return <Status error={error} waiting="Loading the sales summary…" />;
  if (data.rows.length === 0) return <p className="muted">No sales in this period.</p>;
  return (
    <div>
      <h2>Revenue by {data.groupBy}</h2>
      <KpiCards
        kpis={[
          { id: "revenue", label: "Revenue", value: data.total.revenue, format: "money" },
          { id: "orders", label: "Orders", value: data.total.orders, format: "count" },
          { id: "units", label: "Units", value: data.total.units, format: "count" },
        ]}
      />
      <BarChart rows={data.rows.map((r) => ({ label: r.key, value: r.revenue }))} label={`Revenue by ${data.groupBy}`} />
      {data.rows.length < data.groups && <p className="muted">Top {data.rows.length} of {data.groups}.</p>}
    </div>
  );
}

export default SalesChart;
