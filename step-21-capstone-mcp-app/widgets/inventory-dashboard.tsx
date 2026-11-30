import { DataTable, KpiCards, Section } from "./lib";
import { Status, useTool } from "./shared";

// InventoryDashboard (step 21): inventory_dashboard's overview, from the
// widget library: KPI cards (stock value, low items, orders awaiting
// approval, overdue deliveries), the low-stock list and recent movements.
// Kept to two short tables so it stays within the directories' 500px.

interface Dashboard {
  stockValue: number;
  products: number;
  lowCount: number;
  awaitingApproval: number;
  overdue: number;
  low: Array<{ sku: string; name: string; onHand: number; reorderPoint: number; supplier: string | null }>;
  recentMovements: Array<{ at: string; kind: string; quantity: number; sku: string; name: string; reference: string | null }>;
}

function InventoryDashboard() {
  const { data, error } = useTool<Dashboard>("InventoryDashboard");
  if (!data) return <Status error={error} waiting="Building the dashboard…" />;
  return (
    <div>
      <h2>Stockroom</h2>
      <KpiCards
        kpis={[
          { id: "value", label: "Stock value", value: data.stockValue, format: "money" },
          { id: "low", label: `Low (of ${data.products})`, value: data.lowCount, format: "count" },
          { id: "approval", label: "Awaiting approval", value: data.awaitingApproval, format: "count" },
          { id: "overdue", label: "Overdue deliveries", value: data.overdue, format: "count" },
        ]}
      />
      <Section title="Running low">
        <DataTable
          caption="Running low"
          columns={[
            { key: "name", label: "Product" },
            { key: "onHand", label: "On hand", format: "count" },
            { key: "reorderPoint", label: "Reorder at", format: "count" },
            { key: "supplier", label: "Supplier" },
          ]}
          rows={data.low.slice(0, 5)}
          empty="Nothing is low."
        />
      </Section>
      <Section title="Recent movements">
        <DataTable
          caption="Recent movements"
          columns={[
            { key: "when", label: "When" },
            { key: "name", label: "Product" },
            { key: "kind", label: "Kind" },
            { key: "quantity", label: "Qty", format: "count" },
          ]}
          rows={data.recentMovements.slice(0, 5).map((m) => ({ ...m, when: m.at.slice(5, 16).replace("T", " ") }))}
          empty="No movements yet."
        />
      </Section>
    </div>
  );
}

export default InventoryDashboard;
