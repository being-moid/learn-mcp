import { useState } from "react";
import { DataTable, format } from "./lib";
import { Status, textOf, useTool } from "./shared";

// PoCard (step 21): one purchase order: supplier, lines, total, status, its
// timeline (submitted, reminders, approved, sent, received) and the next
// actions the caller's role allows, as buttons. Approve and Receive call the
// tools through the host (app.callServerTool), checked by the server like any
// call. Cancelling is destructive, so it stays a chat action with its own
// confirmation.

interface Po {
  poNumber: string;
  supplier: string;
  status: string;
  expectedDate: string | null;
  note: string | null;
  lines: Array<{ sku: string; name: string; quantity: number; unitCost: number; lineTotal: number }>;
  total: number;
  activity: Array<{ at: string; event: string; actor: string; detail: string | null }>;
  nextActions: string[];
}

const LABELS: Record<string, string> = { approve_purchase_order: "Approve", receive_purchase_order: "Delivery received" };

function PoCard() {
  const { app, data, error } = useTool<Po>("PoCard");
  const [po, setPo] = useState<Po | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const shown = po ?? data;
  if (!shown) return <Status error={error} waiting="Loading the purchase order…" />;

  async function act(tool: string) {
    if (!app || !shown) return;
    setBusy(tool);
    setActionError(null);
    try {
      const res = await app.callServerTool({ name: tool, arguments: { po_number: shown.poNumber } });
      if (res.isError) throw new Error(textOf(res.content));
      setPo(res.structuredContent as unknown as Po);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <h2>
        {shown.poNumber} · {shown.supplier} <span className={`badge ${shown.status}`}>{shown.status}</span>
      </h2>
      <p className="muted">
        {format(shown.total, "money")}
        {shown.expectedDate ? ` · expected ${shown.expectedDate}` : ""}
        {shown.note ? ` · ${shown.note}` : ""}
      </p>
      <DataTable
        caption="Lines"
        columns={[
          { key: "name", label: "Product" },
          { key: "quantity", label: "Qty", format: "count" },
          { key: "unitCost", label: "Unit cost", format: "money" },
          { key: "lineTotal", label: "Total", format: "money" },
        ]}
        rows={shown.lines}
      />
      <ol className="timeline" aria-label="History">
        {shown.activity.map((a, i) => (
          <li key={i}>
            <strong>{a.event}</strong> <span className="muted">{a.at.slice(0, 16).replace("T", " ")}</span>
            {a.detail ? ` · ${a.detail}` : ""}
          </li>
        ))}
      </ol>
      <div className="row">
        {shown.nextActions
          .filter((a) => LABELS[a])
          .map((a) => (
            <button key={a} className="primary" disabled={busy !== null} onClick={() => act(a)}>
              {busy === a ? "Working…" : LABELS[a]}
            </button>
          ))}
      </div>
      {actionError && (
        <p role="alert" className="error">
          {actionError}
        </p>
      )}
    </div>
  );
}

export default PoCard;
