import { DataTable, KpiCards, type Column } from "./lib";
import { Status, useTool } from "./shared";

// RecordsTable (step 19): one table widget for the tools whose results are a
// short list: the draft order (view_draft, the user's Durable Object), an
// import's progress (get_import_status, the queue), a business question's
// rows (answer_business_question) and recent events (list_recent_events).
// Each result has its own shape; an adapter turns it into the library's
// DataTable props, so they all look the same.

type Data = Record<string, unknown>;
interface View {
  title: string;
  columns: Column[];
  rows: Data[];
  empty: string;
  kpis?: Parameters<typeof KpiCards>[0]["kpis"];
  note?: string;
}

const isList = (v: unknown): v is Data[] => Array.isArray(v);

function adapt(data: Data): View {
  if ("importId" in data) {
    return {
      title: `Import ${String(data.importId)}: ${String(data.status)}`,
      kpis: [
        { id: "total", label: "Rows", value: Number(data.totalRows), format: "count" },
        { id: "done", label: "Imported", value: Number(data.doneRows), format: "count" },
        { id: "failed", label: "Failed", value: Number(data.failedRows), format: "count" },
      ],
      columns: [{ key: "rowNumber", label: "Row", format: "count" }, { key: "error", label: "Why it failed" }],
      rows: isList(data.failures) ? data.failures : [],
      empty: "No failed rows.",
      note: data.refusedReason ? String(data.refusedReason) : undefined,
    };
  }
  if ("lines" in data && isList(data.lines)) {
    return {
      title: `Draft order${data.customer ? ` for ${String(data.customer)}` : ""}`,
      columns: [{ key: "product", label: "Product" }, { key: "quantity", label: "Quantity", format: "count" }],
      rows: data.lines,
      empty: "The draft is empty.",
    };
  }
  if ("events" in data && isList(data.events)) {
    return {
      title: "Recent events",
      columns: [
        { key: "occurredAt", label: "When" },
        { key: "orderNumber", label: "Order" },
        { key: "customer", label: "Customer" },
        { key: "total", label: "Total", format: "money" },
        { key: "monthTotal", label: "Month so far", format: "money" },
      ],
      rows: data.events.map((e) => ({ ...e, occurredAt: String(e.occurredAt).replace("T", " ").slice(0, 16) })),
      empty: "No events yet.",
    };
  }
  if ("question" in data && isList(data.rows)) {
    const keys = data.rows.length ? Object.keys(data.rows[0]!) : [];
    const money = /revenue|total|value|price|spent/i;
    const count = /orders|units|customers|count|lines/i;
    return {
      title: String(data.question).replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()),
      columns: keys.map((k) => ({ key: k, label: k.replace(/_/g, " "), format: money.test(k) ? "money" : count.test(k) ? "count" : "text" })),
      rows: data.rows,
      empty: "No rows for this question.",
    };
  }
  return { title: "Results", columns: [], rows: [], empty: "Nothing to show." };
}

function RecordsTable() {
  const { data, error } = useTool<Data>("RecordsTable");
  if (!data) return <Status error={error} waiting="Loading…" />;
  const view = adapt(data);
  return (
    <div>
      <h2>{view.title}</h2>
      {view.kpis && <KpiCards kpis={view.kpis} />}
      <DataTable caption={view.title} columns={view.columns} rows={view.rows} empty={view.empty} />
      {view.note && <p className="muted">{view.note}</p>}
    </div>
  );
}

export default RecordsTable;
