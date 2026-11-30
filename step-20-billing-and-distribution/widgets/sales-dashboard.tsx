import { BarChart, DataTable, KpiCards, Section, type Kpi } from "./lib";
import { Status, useTool } from "./shared";

// SalesDashboard (step 19): show_sales_dashboard's overview, composed from
// the widget library. Each section comes from a different part of the server:
//   KPIs, the monthly chart and the latest orders   Neon (row-level security)
//   My draft order                                  the user's UserState Durable Object
//   My imports                                      the import queue's records
//   Reports                                         the sales-report Workflow's runs
// A section the user's role can't see (a Member without sales:write has no
// draft) is left out rather than shown empty.

interface Dashboard {
  monthLabel: string;
  kpis: Kpi[];
  monthly: Array<{ month: string; revenue: number }>;
  latestOrders: Array<Record<string, unknown>>;
  draft: { customer: string | null; lines: Array<{ product: string; quantity: number }> } | null;
  imports: Array<Record<string, unknown>>;
  reports: Array<Record<string, unknown>>;
}

function SalesDashboard() {
  const { data, error } = useTool<Dashboard>("SalesDashboard");
  if (!data) return <Status error={error} waiting="Building the dashboard…" />;
  return (
    <div>
      <h2>Sales dashboard: {data.monthLabel}</h2>
      <KpiCards kpis={data.kpis} />
      <Section title="Revenue by month">
        <BarChart rows={data.monthly.map((m) => ({ label: m.month, value: m.revenue }))} label="Revenue by month" />
      </Section>
      <Section title="Latest orders">
        <DataTable
          caption="Latest orders"
          columns={[
            { key: "orderNumber", label: "Order" },
            { key: "orderDate", label: "Date" },
            { key: "customer", label: "Customer" },
            { key: "total", label: "Total", format: "money" },
          ]}
          rows={data.latestOrders}
          empty="No orders yet."
        />
      </Section>
      <div className="grid-2">
        {data.draft && (
          <Section title={`My draft${data.draft.customer ? ` for ${data.draft.customer}` : ""}`}>
            <DataTable columns={[{ key: "product", label: "Product" }, { key: "quantity", label: "Qty", format: "count" }]} rows={data.draft.lines} empty="Empty." />
          </Section>
        )}
        <Section title="My imports">
          <DataTable columns={[{ key: "importId", label: "Import" }, { key: "status", label: "Status" }, { key: "totalRows", label: "Rows", format: "count" }]} rows={data.imports} empty="No imports." />
        </Section>
        <Section title="Reports">
          <DataTable columns={[{ key: "reportId", label: "Report" }, { key: "year", label: "Year" }, { key: "status", label: "Status" }]} rows={data.reports} empty="No reports yet." />
        </Section>
      </div>
    </div>
  );
}

export default SalesDashboard;
