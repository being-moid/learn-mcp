import { useState } from "react";
import { format } from "./lib";
import { Status, textOf, useTool } from "./shared";

// StockTable (step 21): list_stock's products with on-hand quantity, reorder
// point and a low flag. "Reorder low items" asks the host to call
// open_reorder_form (app.callServerTool), which the server checks like any
// other call, and shows the result in the chat as the reorder form.

interface Level {
  sku: string;
  name: string;
  unit: string;
  onHand: number;
  reorderPoint: number;
  reorderQuantity: number;
  unitCost: number;
  stockValue: number;
  low: boolean;
  supplier: string | null;
}

function StockTable() {
  const { app, data, error } = useTool<{ products: Level[] }>("StockTable");
  const [asked, setAsked] = useState<string | null>(null);
  if (!data) return <Status error={error} waiting="Loading stock…" />;
  if (data.products.length === 0) return <p className="muted">No products match.</p>;
  const low = data.products.filter((p) => p.low);

  async function reorder() {
    if (!app) return;
    setAsked("Opening the reorder form…");
    // Ask the model to open the form in the conversation, so it shows as its own screen.
    const res = await app.sendMessage({ role: "user", content: [{ type: "text", text: "Open the reorder form for the low items." }] }).catch((e: unknown) => ({ isError: true, content: [{ type: "text", text: String(e) }] }));
    setAsked((res as { isError?: boolean }).isError ? textOf((res as { content: unknown }).content) || "Couldn't ask for the form." : null);
  }

  return (
    <div>
      <h2>
        Stock · {data.products.length} product(s){low.length ? ` · ${low.length} low` : ""}
      </h2>
      <table>
        <caption className="sr-only">Stock levels</caption>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col" className="num">On hand</th>
            <th scope="col" className="num">Reorder at</th>
            <th scope="col">Supplier</th>
          </tr>
        </thead>
        <tbody>
          {data.products.map((p) => (
            <tr key={p.sku}>
              <td>
                {p.name} <span className="muted">{p.sku}</span>
                {p.low && <span className="badge warn">Low</span>}
              </td>
              <td className="num">
                {format(p.onHand, "count")} {p.unit}
              </td>
              <td className="num">{format(p.reorderPoint, "count")}</td>
              <td>{p.supplier ?? "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {low.length > 0 && (
        <div className="row">
          <button className="primary" onClick={reorder} disabled={asked !== null}>
            Reorder low items
          </button>
          {asked && <span className="muted">{asked}</span>}
        </div>
      )}
    </div>
  );
}

export default StockTable;
