import { useEffect, useState } from "react";
import { money, Status, textOf, useTool } from "./shared";

// OrdersTable: renders list_orders' result as a table. "Load more" calls
// list_orders again through the host (app.callServerTool) with the same
// filters and the nextCursor, so paging happens in the widget without a new
// chat message; the server checks that call like any other.

interface Order {
  orderNumber: string;
  orderDate: string;
  customer: string;
  lines: number;
  units: number;
  total: number;
}
interface Page {
  orders: Order[];
  nextCursor?: string;
}

function OrdersTable() {
  const { app, data, input, error } = useTool<Page>("OrdersTable");
  const [orders, setOrders] = useState<Order[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setOrders(data.orders);
    setCursor(data.nextCursor);
  }, [data]);

  async function loadMore() {
    if (!app || !cursor) return;
    setLoading(true);
    setLoadError(null);
    try {
      const { cursor: _old, ...filters } = input ?? {};
      const result = await app.callServerTool({ name: "list_orders", arguments: { ...filters, cursor } });
      if (result.isError) throw new Error(textOf(result.content));
      const page = result.structuredContent as unknown as Page;
      setOrders((shown) => [...shown, ...page.orders]);
      setCursor(page.nextCursor);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't load more orders.");
    } finally {
      setLoading(false);
    }
  }

  if (!data) return <Status error={error} waiting="Loading orders…" />;
  if (orders.length === 0) return <p className="muted">No orders match.</p>;
  return (
    <div>
      <h2>Orders</h2>
      <table>
        <thead>
          <tr>
            <th scope="col">Order</th>
            <th scope="col">Date</th>
            <th scope="col">Customer</th>
            <th scope="col" className="num">Units</th>
            <th scope="col" className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.orderNumber}>
              <td>{o.orderNumber}</td>
              <td>{o.orderDate}</td>
              <td>{o.customer}</td>
              <td className="num">{o.units}</td>
              <td className="num">{money(o.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <span className="muted">{orders.length} shown</span>
        {cursor && (
          <button onClick={loadMore} disabled={loading}>
            {loading ? "Loading…" : "Load more"}
          </button>
        )}
      </div>
      {loadError && <p role="alert" className="error">{loadError}</p>}
    </div>
  );
}

export default OrdersTable;
