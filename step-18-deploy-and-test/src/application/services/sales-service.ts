import { can, type Membership } from "../../domain/entities/membership";
import { ForbiddenError, GuardrailError } from "../../domain/errors";
import type { SalesRepository } from "../../domain/ports/persistence/sales-repository";
import type {
  Answer,
  BusinessQuestion,
  Catalog,
  CreatedOrder,
  DesignComparison,
  KeyedRow,
  NewOrderLine,
  OrderListItem,
  OrderPosition,
  QuestionParameters,
  SalesSummary,
  SchemaTable,
  SummaryGroup,
} from "../../domain/sales";

// Reading the caller's company's sales. The repository was built for the
// caller's company (from the verified membership), so nothing here, or in
// the tools above it, can name a company. This layer checks the permission,
// the rules for a question's parameters, and works out what a design
// comparison shows.

export interface ComparisonResult {
  comparison: DesignComparison;
  flat: KeyedRow[];
  normalized: KeyedRow[];
  flatRowsSkipped: number;
  /** Plain-English findings, one per difference. */
  differences: string[];
}

export interface OrdersPage {
  orders: OrderListItem[];
  /** Opaque: pass it back as `cursor` for the next page. Absent on the last page. */
  nextCursor?: string;
}

export interface OrderListRequest {
  from?: string;
  to?: string;
  customer?: string;
  product?: string;
  limit: number;
  cursor?: string;
}

export interface CreateOrderRequest {
  customer: string;
  lines: NewOrderLine[];
  /** Defaults to today. */
  orderDate?: string;
}

export class SalesService {
  constructor(
    private readonly sales: SalesRepository,
    private readonly caller: Membership,
    /** Today's date (UTC), YYYY-MM-DD; a parameter so tests can fix it. */
    private readonly today: () => string = () => new Date().toISOString().slice(0, 10),
    /** Told about each recorded order (step 15: publishes order.created to the events queue). */
    private readonly onOrderCreated: (order: CreatedOrder) => Promise<void> = async () => {},
  ) {}

  async describeSchema(): Promise<SchemaTable[]> {
    this.require();
    return this.sales.describeSchema();
  }

  async answer(question: BusinessQuestion, parameters: QuestionParameters): Promise<Answer> {
    this.require();
    if (question === "customer_orders" && !parameters.customer) {
      throw new GuardrailError("customer_orders needs `customer`: part of the customer's name, e.g. \"Corner\". Use best_customers to see the names.");
    }
    checkPeriod(parameters.from, parameters.to);
    return this.sales.answer(question, parameters);
  }

  async compare(comparison: DesignComparison): Promise<ComparisonResult> {
    this.require();
    const rows = await this.sales.compare(comparison);
    return { comparison, ...rows, differences: differences(rows.flat, rows.normalized, rows.flatRowsSkipped) };
  }

  async listOrders(request: OrderListRequest): Promise<OrdersPage> {
    this.require();
    checkPeriod(request.from, request.to);
    const page = await this.sales.listOrders({ ...request, after: request.cursor ? decodeCursor(request.cursor) : undefined });
    return { orders: page.orders, nextCursor: page.next ? encodeCursor(page.next) : undefined };
  }

  async summary(groupBy: SummaryGroup, period: { from?: string; to?: string }, limit: number): Promise<SalesSummary> {
    this.require();
    checkPeriod(period.from, period.to);
    return this.sales.summary(groupBy, period, limit);
  }

  /** Customers and products for the order form; opening it needs sales:write, like recording. */
  async catalog(): Promise<Catalog> {
    this.require("sales:write");
    return this.sales.catalog();
  }

  async createOrder(request: CreateOrderRequest): Promise<CreatedOrder> {
    this.require("sales:write");
    const orderDate = request.orderDate ?? this.today();
    if (orderDate > this.today()) throw new GuardrailError(`The order date ${orderDate} is in the future. Use today (${this.today()}) or an earlier day.`);
    // One line per product: the same product twice would break the order's
    // key (one row per order and product), so ask for a single line instead.
    const seen = new Set<string>();
    for (const line of request.lines) {
      const name = line.product.trim().toLowerCase();
      if (seen.has(name)) throw new GuardrailError(`"${line.product}" is on the order twice. Put it on one line with the total quantity.`);
      seen.add(name);
    }
    const created = await this.sales.createOrder({
      customer: request.customer.trim(),
      orderDate,
      lines: request.lines.map((l) => ({ product: l.product.trim(), quantity: l.quantity })),
    });
    // After the order is saved. A failure to publish doesn't undo the order
    // or fail the call; the order is still in the database and in list_orders.
    await this.onOrderCreated(created).catch(() => {});
    return created;
  }

  private require(permission: "sales:read" | "sales:write" = "sales:read"): void {
    if (!can(this.caller, permission)) throw new ForbiddenError(permission);
  }
}

function checkPeriod(from?: string, to?: string): void {
  if (from && to && from > to) throw new GuardrailError(`\`from\` (${from}) is after \`to\` (${to}). Swap them.`);
}

// The cursor is where the last page stopped, as base64url JSON. Opaque to the
// model (it only passes it back), and checked on the way in, because it comes
// from the model like any other input.
export function encodeCursor(position: OrderPosition): string {
  return btoa(JSON.stringify([position.orderDate, position.orderId])).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(cursor: string): OrderPosition {
  try {
    const [orderDate, orderId] = JSON.parse(atob(cursor.replace(/-/g, "+").replace(/_/g, "/"))) as [unknown, unknown];
    if (typeof orderDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(orderDate) && Number.isInteger(orderId) && (orderId as number) > 0) {
      return { orderDate, orderId: orderId as number };
    }
  } catch {
    // falls through to the error below
  }
  throw new GuardrailError("That cursor isn't one list_orders gave. Start again without a cursor.");
}

/** Compares the two sides key by key and says what differs, in words a model can repeat. */
export function differences(flat: KeyedRow[], normalized: KeyedRow[], flatRowsSkipped: number): string[] {
  const found: string[] = [];
  if (flatRowsSkipped > 0) {
    found.push(
      `The spreadsheet query had to leave out ${flatRowsSkipped} row(s) whose cells hold two products, two prices and two quantities (they can't be summed), so its totals are missing those sales.`,
    );
  }
  if (normalized.length === 0) {
    found.push("Your company has no sales in the normalized tables yet (the sample data hasn't been loaded into it), so there is nothing to compare the spreadsheet with.");
    return found;
  }
  const normalizedByKey = new Map(normalized.map((r) => [r.key, r]));
  const flatKeys = new Set(flat.map((r) => r.key));
  for (const row of flat) {
    // Several values in one answer: the spreadsheet stored the fact more than once and the copies disagree.
    for (const [field, value] of Object.entries(row.values)) {
      if (typeof value === "string" && value.includes(" | ")) {
        const one = normalizedByKey.get(row.key)?.values[field];
        found.push(`${row.key}: the spreadsheet has ${value.split(" | ").length} different ${field} (${value}); the normalized design stores one${one !== undefined ? ` (${one})` : ""}.`);
      }
    }
    const match = normalizedByKey.get(row.key);
    if (!match) {
      found.push(`"${row.key}" appears only in the spreadsheet: ${describe(row.values)}.`);
      continue;
    }
    for (const [field, value] of Object.entries(row.values)) {
      const other = match.values[field];
      if (typeof value === "number" && typeof other === "number" && Math.abs(value - other) >= 0.005) {
        found.push(`${row.key}: ${field} is ${value} in the spreadsheet but ${other} in the normalized tables.`);
      }
    }
  }
  for (const row of normalized) {
    if (!flatKeys.has(row.key)) found.push(`"${row.key}" appears only in the normalized tables: ${describe(row.values)}.`);
  }
  if (found.length === 0) found.push("Both designs give the same answer to this question.");
  return found;
}

function describe(values: Record<string, string | number>): string {
  return Object.entries(values).map(([k, v]) => `${k} ${v}`).join(", ");
}
