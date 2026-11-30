import { useState } from "react";
import { Field, format } from "./lib";
import { Status, textOf, useTool } from "./shared";

// ReorderForm (step 21): open_reorder_form's low products, grouped by
// supplier, with suggested quantities to edit. Submitting calls
// create_purchase_order through the host (app.callServerTool), so the server
// checks the caller's permission and validates every line, exactly as when
// the model calls it. The order is submitted for a manager's approval.

interface Group {
  supplier: string;
  leadTimeDays: number;
  lines: Array<{ sku: string; name: string; onHand: number; reorderPoint: number; quantity: number; unitCost: number }>;
}

function ReorderForm() {
  const { app, data, error } = useTool<{ groups: Group[]; suppliers: string[] }>("ReorderForm");
  const [chosen, setChosen] = useState(0);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [note, setNote] = useState("");
  const [state, setState] = useState<{ saving?: boolean; done?: string; error?: string }>({});
  if (!data) return <Status error={error} waiting="Finding what's low…" />;
  const groups = data.groups.filter((g) => g.supplier !== "No preferred supplier");
  if (groups.length === 0) return <p className="muted">Nothing with a supplier is at or below its reorder point.</p>;
  const group = groups[Math.min(chosen, groups.length - 1)]!;
  const quantity = (sku: string, suggested: number) => qty[`${group.supplier}:${sku}`] ?? suggested;
  const lines = group.lines.map((l) => ({ ...l, quantity: quantity(l.sku, l.quantity) })).filter((l) => l.quantity > 0);
  const total = lines.reduce((s, l) => s + l.quantity * l.unitCost, 0);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!app || lines.length === 0) return;
    setState({ saving: true });
    try {
      const res = await app.callServerTool({ name: "create_purchase_order", arguments: { supplier: group.supplier, lines: lines.map((l) => ({ sku: l.sku, quantity: l.quantity })), ...(note ? { note } : {}) } });
      if (res.isError) throw new Error(textOf(res.content));
      const po = res.structuredContent as { poNumber: string; total: number };
      setState({ done: `Submitted ${po.poNumber} to ${group.supplier} for approval (${format(po.total, "money")}).` });
    } catch (err) {
      setState({ error: err instanceof Error ? err.message : "The order wasn't submitted." });
    }
  }

  if (state.done) return <p role="status">{state.done}</p>;
  return (
    <form onSubmit={submit}>
      <h2>Reorder</h2>
      {groups.length > 1 && (
        <Field label="Supplier">
          <select value={chosen} onChange={(e) => setChosen(Number(e.target.value))}>
            {groups.map((g, i) => (
              <option key={g.supplier} value={i}>
                {g.supplier} ({g.lines.length} low)
              </option>
            ))}
          </select>
        </Field>
      )}
      <p className="muted">
        {group.supplier} · delivers in about {group.leadTimeDays} day(s)
      </p>
      <table>
        <caption className="sr-only">Products to reorder</caption>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col" className="num">On hand</th>
            <th scope="col" className="num">Order</th>
          </tr>
        </thead>
        <tbody>
          {group.lines.map((l) => (
            <tr key={l.sku}>
              <td>
                {l.name} <span className="muted">{l.sku}</span>
              </td>
              <td className="num">
                {l.onHand} / {l.reorderPoint}
              </td>
              <td className="num">
                <input
                  type="number"
                  min={0}
                  max={100000}
                  aria-label={`Quantity of ${l.name}`}
                  value={quantity(l.sku, l.quantity)}
                  onChange={(e) => setQty({ ...qty, [`${group.supplier}:${l.sku}`]: Math.max(0, Number(e.target.value)) })}
                  style={{ width: 80 }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Field label="Note for the approver (optional)">
        <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <div className="row">
        <button className="primary" type="submit" disabled={state.saving || lines.length === 0}>
          {state.saving ? "Submitting…" : `Submit for approval · ${format(total, "money")}`}
        </button>
      </div>
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}

export default ReorderForm;
