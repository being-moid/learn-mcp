import { DataTable } from "./lib";
import { Status, useTool } from "./shared";

// RecordsTable: the purchase-order draft (view_po_draft, add_to_po_draft,
// set_po_draft_quantity), kept in the user's own Durable Object. A small
// table from the widget library; submitting stays a chat action
// (submit_po_draft) so the user confirms it in words.

interface Draft {
  supplier: string | null;
  lines: Array<{ sku: string; quantity: number }>;
  updatedAt: string | null;
}

function RecordsTable() {
  const { data, error } = useTool<Draft>("RecordsTable");
  if (!data) return <Status error={error} waiting="Loading the draft…" />;
  return (
    <div>
      <h2>Purchase-order draft{data.supplier ? ` for ${data.supplier}` : ""}</h2>
      <DataTable caption="Draft lines" columns={[{ key: "sku", label: "SKU" }, { key: "quantity", label: "Quantity", format: "count" }]} rows={data.lines} empty="The draft is empty." />
      {data.lines.length > 0 && <p className="muted">Say “submit the draft” to send it for approval.</p>}
    </div>
  );
}

export default RecordsTable;
