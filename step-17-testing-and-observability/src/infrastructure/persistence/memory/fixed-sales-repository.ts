import { NotFoundError } from "../../../domain/errors";
import type { SalesRepository } from "../../../domain/ports/persistence/sales-repository";
import type {
  Answer,
  BusinessQuestion,
  Catalog,
  CreatedOrder,
  DesignComparison,
  DesignComparisonRows,
  NewOrder,
  OrderFilter,
  OrderListItem,
  OrderPage,
  QuestionParameters,
  SalesSummary,
  SchemaTable,
  SummaryGroup,
} from "../../../domain/sales";

// Five orders, newest first, enough to page through in a test.
const ORDERS: OrderListItem[] = [
  { orderId: 5, orderNumber: "SO-0005", orderDate: "2026-11-20", customer: "Corner Market", lines: 2, units: 5, total: 41.5 },
  { orderId: 4, orderNumber: "SO-0004", orderDate: "2026-11-12", customer: "Bluebonnet Grocers", lines: 1, units: 2, total: 25.98 },
  { orderId: 3, orderNumber: "SO-0003", orderDate: "2026-11-12", customer: "Corner Market", lines: 3, units: 9, total: 60 },
  { orderId: 2, orderNumber: "SO-0002", orderDate: "2026-10-03", customer: "Old Town Grocer", lines: 1, units: 1, total: 12.99 },
  { orderId: 1, orderNumber: "SO-0001", orderDate: "2026-09-28", customer: "Bluebonnet Grocers", lines: 2, units: 4, total: 30 },
];
const PRODUCTS: Record<string, number> = { "Olive Oil 1L": 12.99, "Kettle Chips 150g": 3.5 };
// Looked up case-insensitively, as the SQL does.
const PRICES: Record<string, number> = Object.fromEntries(Object.entries(PRODUCTS).map(([n, p]) => [n.toLowerCase(), p]));
const CUSTOMERS = ["Corner Market", "Bluebonnet Grocers", "Old Town Grocer"];
// New orders are numbered per company from SO-0006 (after the five above).
const nextOrderNumber = new Map<string, number>();

// Stands in for Neon in the Workers-runtime tests (vitest.config.ts sets
// DATABASE_FOR_TESTS=memory), which can't reach a database. It returns small
// fixed answers so the tools' contracts can be tested; the real SQL is tested
// against a Neon branch by `npm run test:db` (test-db/).
export class FixedSalesRepository implements SalesRepository {
  constructor(private readonly organizationId: string) {}

  async describeSchema(): Promise<SchemaTable[]> {
    return [
      {
        name: "public.orders",
        description: "One row per order.",
        columns: [
          { name: "org_id", type: "text", nullable: false },
          { name: "order_id", type: "integer", nullable: false },
        ],
        constraints: [{ name: "orders_pkey", kind: "primary key", definition: "PRIMARY KEY (org_id, order_id)" }],
      },
    ];
  }

  async answer(question: BusinessQuestion, parameters: QuestionParameters): Promise<Answer> {
    // Echoes what it was asked, so a test can see the parameters arrive, and
    // the company it was built for, so a test can see it came from the token.
    return { question, rows: [{ organization: this.organizationId, limit: parameters.limit, customer: parameters.customer ?? null }] };
  }

  async compare(_comparison: DesignComparison): Promise<DesignComparisonRows> {
    return {
      flat: [{ key: "Corner Market", values: { cities: "Austin | Round Rock" } }],
      normalized: [{ key: "Corner Market", values: { cities: "Round Rock" } }],
      flatRowsSkipped: 0,
    };
  }

  async listOrders(f: OrderFilter): Promise<OrderPage> {
    const matching = ORDERS.filter(
      (o) =>
        (!f.from || o.orderDate >= f.from) &&
        (!f.to || o.orderDate <= f.to) &&
        (!f.customer || o.customer.toLowerCase().includes(f.customer.toLowerCase())) &&
        (!f.after || o.orderDate < f.after.orderDate || (o.orderDate === f.after.orderDate && o.orderId < f.after.orderId)),
    );
    const page = matching.slice(0, f.limit);
    const last = page.at(-1);
    return { orders: page, next: matching.length > f.limit && last ? { orderDate: last.orderDate, orderId: last.orderId } : undefined };
  }

  async summary(groupBy: SummaryGroup, _period: { from?: string; to?: string }, limit: number): Promise<SalesSummary> {
    const rows = [
      { key: groupBy === "month" ? "2026-10" : "First", orders: 2, units: 5, revenue: 42.99 },
      { key: groupBy === "month" ? "2026-11" : "Second", orders: 3, units: 16, revenue: 127.48 },
    ];
    return { groupBy, rows: rows.slice(0, limit), groups: rows.length, total: { orders: 5, units: 21, revenue: 170.47 } };
  }

  async catalog(): Promise<Catalog> {
    return { customers: [...CUSTOMERS], products: Object.entries(PRODUCTS).map(([name, listPrice]) => ({ name, listPrice })) };
  }

  async createOrder(order: NewOrder): Promise<CreatedOrder> {
    const customer = CUSTOMERS.find((c) => c.toLowerCase() === order.customer.toLowerCase());
    if (!customer) throw new NotFoundError(`No customer named "${order.customer}" in your company.`);
    const lines = order.lines.map((l) => {
      const unitPrice = PRICES[l.product.toLowerCase()];
      if (unitPrice === undefined) throw new NotFoundError(`No product named "${l.product}" in your company.`);
      return { product: l.product, quantity: l.quantity, unitPrice, lineTotal: Math.round(unitPrice * l.quantity * 100) / 100 };
    });
    return {
      orderNumber: `SO-${String(this.takeOrderNumber()).padStart(4, "0")}`,
      orderDate: order.orderDate,
      customer,
      lines,
      total: Math.round(lines.reduce((sum, l) => sum + l.lineTotal, 0) * 100) / 100,
    };
  }

  private takeOrderNumber(): number {
    const n = nextOrderNumber.get(this.organizationId) ?? 6;
    nextOrderNumber.set(this.organizationId, n + 1);
    return n;
  }
}
