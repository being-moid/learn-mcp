import { useEffect, useState } from "react";
import { money, Status, textOf, useTool } from "./shared";

// OrderForm: an order-entry form filled from open_order_form's result (the
// company's customers and products). Submitting calls create_order through
// the host (app.callServerTool): the server checks the caller's company and
// sales:write on that call exactly as when the model calls it. Then the
// model is told what was recorded (app.updateModelContext), without a new
// chat message.

interface Catalog {
  customers: string[];
  products: Array<{ name: string; listPrice: number }>;
}
interface Line {
  product: string;
  quantity: number;
}
interface Created {
  orderNumber: string;
  orderDate: string;
  customer: string;
  total: number;
}

function OrderForm() {
  const { app, data, input, error } = useTool<Catalog>("OrderForm");
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState<Line[]>([{ product: "", quantity: 1 }]);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ created?: Created; error?: string } | null>(null);

  // The model may pre-fill the customer it was asked about.
  useEffect(() => {
    if (typeof input?.customer === "string" && data?.customers.includes(input.customer)) setCustomer(input.customer);
  }, [input, data]);

  if (!data) return <Status error={error} waiting="Loading the order form…" />;
  const price = (name: string) => data.products.find((p) => p.name === name)?.listPrice ?? 0;
  const total = lines.reduce((sum, l) => sum + price(l.product) * l.quantity, 0);
  const ready = customer && lines.every((l) => l.product && l.quantity >= 1) && new Set(lines.map((l) => l.product)).size === lines.length;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!app || !ready) return;
    setSaving(true);
    setResult(null);
    try {
      const res = await app.callServerTool({ name: "create_order", arguments: { customer, lines } });
      if (res.isError) {
        setResult({ error: textOf(res.content) });
        return;
      }
      const created = res.structuredContent as unknown as Created;
      setResult({ created });
      await app
        .updateModelContext({ content: [{ type: "text", text: `The user recorded order ${created.orderNumber} for ${created.customer} (total ${money(created.total)}) with the order form.` }] })
        .catch(() => {}); // a host without it still shows the result here
    } catch (err) {
      setResult({ error: err instanceof Error ? err.message : "The order wasn't recorded." });
    } finally {
      setSaving(false);
    }
  }

  if (result?.created) {
    const c = result.created;
    return (
      <p role="status">
        Recorded <strong>{c.orderNumber}</strong> for {c.customer} on {c.orderDate}, total {money(c.total)}.
      </p>
    );
  }
  return (
    <form onSubmit={submit}>
      <h2>New order</h2>
      <div className="row">
        <label htmlFor="customer">Customer</label>
        <select id="customer" value={customer} onChange={(e) => setCustomer(e.target.value)} required>
          <option value="">Choose…</option>
          {data.customers.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </div>
      {lines.map((line, i) => (
        <div className="row" key={i}>
          <select aria-label={`Product ${i + 1}`} value={line.product} onChange={(e) => setLines(lines.map((l, j) => (j === i ? { ...l, product: e.target.value } : l)))} required>
            <option value="">Product…</option>
            {data.products.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name} ({money(p.listPrice)})
              </option>
            ))}
          </select>
          <input
            aria-label={`Quantity ${i + 1}`}
            type="number"
            min={1}
            max={1000}
            value={line.quantity}
            onChange={(e) => setLines(lines.map((l, j) => (j === i ? { ...l, quantity: Number(e.target.value) } : l)))}
            style={{ width: 80 }}
          />
          {lines.length > 1 && (
            <button type="button" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}>
              Remove
            </button>
          )}
        </div>
      ))}
      <div className="row">
        {lines.length < 20 && (
          <button type="button" onClick={() => setLines([...lines, { product: "", quantity: 1 }])}>
            Add line
          </button>
        )}
        <span className="muted">At list price: {money(total)}</span>
      </div>
      <div className="row">
        <button className="primary" type="submit" disabled={!ready || saving}>
          {saving ? "Recording…" : "Record order"}
        </button>
      </div>
      {result?.error && <p role="alert" className="error">{result.error}</p>}
    </form>
  );
}

export default OrderForm;
