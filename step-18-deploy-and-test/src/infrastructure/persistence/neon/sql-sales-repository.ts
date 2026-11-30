import { GuardrailError, NotFoundError } from "../../../domain/errors";
import type { SalesRepository } from "../../../domain/ports/persistence/sales-repository";
import {
  TABLE_DESCRIPTIONS,
  type Answer,
  type BusinessQuestion,
  type Catalog,
  type CreatedOrder,
  type DesignComparison,
  type DesignComparisonRows,
  type KeyedRow,
  type NewOrder,
  type OrderFilter,
  type OrderPage,
  type QuestionParameters,
  type SalesSummary,
  type SchemaTable,
  type SummaryGroup,
} from "../../../domain/sales";
import type { QueryFn, TenantDatabase } from "./tenant-database";

export type { QueryFn } from "./tenant-database";

// The sales queries, for one company. Every one is fixed SQL written here and
// reviewed; the only things that vary are values passed as parameters ($1,
// $2, ...), which Postgres never runs as SQL. The model chooses a question by
// name; it can't change the SQL.
//
// Two guards keep companies apart, and each would hold without the other:
//   1. The SQL: $1 is always the company (org_id), set once in the
//      constructor from the caller's verified membership. Every query filters
//      every table by it, and the joins match on org_id too.
//   2. The database: every method runs inside forTenant, which sets the
//      company for the transaction, and row-level security (Neon migration
//      0007) shows only that company's rows whatever the SQL says.
//
// The queries run through a TenantDatabase, so the same SQL runs in the
// Worker (through Hyperdrive) and in the database tests (a Node connection).

// Every question reads this company's order lines in [from, to]: FROM_LINES
// joins them, IN_PERIOD filters them. Dates are compared as dates; a missing
// bound means "no limit".
const FROM_LINES = `
  FROM orders o
  JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id`;
const IN_PERIOD = `
  o.org_id = $1
  AND o.order_date >= coalesce($2::date, '-infinity'::date)
  AND o.order_date <= coalesce($3::date, 'infinity'::date)`;
// Joins to the rest of the schema; each matches on org_id as well as the ID.
const WITH_PRODUCTS = `
  JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
  JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id`;
const WITH_CUSTOMERS = `
  JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id`;

const REVENUE = "sum(i.quantity * i.unit_price)";

// Every question is sent the same five parameters, but not every question
// uses all five, and Postgres refuses a statement given a parameter it never
// mentions. This clause, put in front of each one, mentions all five and
// gives each its type; it is never read.
const PARAMETERS = "WITH parameters AS (SELECT $1::text AS org_id, $2::date AS from_date, $3::date AS to_date, $4::integer AS max_rows, $5::text AS customer)";

/** SQL per question. Parameters: $1 org, $2 from, $3 to, $4 limit, $5 customer. */
const QUESTIONS: Record<BusinessQuestion, string> = {
  monthly_revenue: `
    SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
           count(DISTINCT o.order_id) AS orders, ${REVENUE} AS revenue
    ${FROM_LINES}
    WHERE ${IN_PERIOD}
    GROUP BY 1 ORDER BY 1`,

  top_products: `
    SELECT p.name AS product, c.name AS category, sum(i.quantity) AS units, ${REVENUE} AS revenue
    ${FROM_LINES} ${WITH_PRODUCTS}
    WHERE ${IN_PERIOD}
    GROUP BY p.name, c.name ORDER BY revenue DESC, p.name LIMIT $4`,

  best_customers: `
    SELECT cu.name AS customer, cu.city, count(DISTINCT o.order_id) AS orders, ${REVENUE} AS revenue
    ${FROM_LINES} ${WITH_CUSTOMERS}
    WHERE ${IN_PERIOD}
    GROUP BY cu.name, cu.city ORDER BY revenue DESC, cu.name LIMIT $4`,

  revenue_by_category: `
    SELECT c.name AS category, sum(i.quantity) AS units, ${REVENUE} AS revenue
    ${FROM_LINES} ${WITH_PRODUCTS}
    WHERE ${IN_PERIOD}
    GROUP BY c.name ORDER BY revenue DESC`,

  revenue_by_city: `
    SELECT cu.city, count(DISTINCT cu.customer_id) AS customers, ${REVENUE} AS revenue
    ${FROM_LINES} ${WITH_CUSTOMERS}
    WHERE ${IN_PERIOD}
    GROUP BY cu.city ORDER BY revenue DESC`,

  average_order_value: `
    SELECT count(DISTINCT o.order_id) AS orders, coalesce(${REVENUE}, 0) AS revenue,
           round(coalesce(${REVENUE}, 0) / nullif(count(DISTINCT o.order_id), 0), 2) AS average_order_value
    ${FROM_LINES}
    WHERE ${IN_PERIOD}`,

  largest_orders: `
    SELECT o.order_number, o.order_date::text AS order_date, cu.name AS customer, count(*) AS lines, ${REVENUE} AS revenue
    ${FROM_LINES} ${WITH_CUSTOMERS}
    WHERE ${IN_PERIOD}
    GROUP BY o.order_number, o.order_date, cu.name ORDER BY revenue DESC, o.order_number LIMIT $4`,

  // position() matches the name literally: % and _ in the input mean nothing special.
  customer_orders: `
    SELECT cu.name AS customer, o.order_number, o.order_date::text AS order_date, count(*) AS lines, ${REVENUE} AS revenue
    ${FROM_LINES} ${WITH_CUSTOMERS}
    WHERE ${IN_PERIOD} AND position(lower($5::text) IN lower(cu.name)) > 0
    GROUP BY cu.name, o.order_number, o.order_date ORDER BY o.order_date DESC, o.order_number DESC LIMIT $4`,

  price_changes: `
    SELECT p.name AS product, p.list_price, i.unit_price AS sold_at, count(*) AS lines,
           min(o.order_date)::text AS first_sold, max(o.order_date)::text AS last_sold
    ${FROM_LINES} ${WITH_PRODUCTS}
    WHERE ${IN_PERIOD}
      AND i.product_id IN (
        SELECT product_id FROM order_items WHERE org_id = $1 GROUP BY product_id HAVING count(DISTINCT unit_price) > 1
      )
    GROUP BY p.name, p.list_price, i.unit_price ORDER BY p.name, first_sold`,

  // Not built on the order lines: it lists customers, including ones with no orders at all.
  inactive_customers: `
    SELECT cu.name AS customer, cu.city, max(o.order_date)::text AS last_order
    FROM customers cu
    LEFT JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
    WHERE cu.org_id = $1
    GROUP BY cu.name, cu.city
    HAVING max(o.order_date) IS NULL OR max(o.order_date) < coalesce($2::date, current_date - 60)
    ORDER BY last_order NULLS FIRST, cu.name LIMIT $4`,
};

// The comparisons: the same question asked of the spreadsheet, as someone
// would write it against that design, and of this company's normalized tables.
// The flat queries leave out rows whose cells hold two values (they can't be
// summed). $1 is the company, for the normalized side only: the spreadsheet is
// the sample data the companies were seeded from, not any company's rows.
const SINGLE_VALUE_ROWS = "product_name NOT LIKE '%,%'";

const COMPARISONS: Record<DesignComparison, { flat: string; normalized: string }> = {
  total_revenue: {
    flat: `SELECT 'all sales' AS key, sum(unit_price::numeric * quantity::integer) AS revenue
           FROM staging.flat_sales WHERE ${SINGLE_VALUE_ROWS}`,
    normalized: `SELECT 'all sales' AS key, coalesce(sum(quantity * unit_price), 0) AS revenue
                 FROM order_items WHERE org_id = $1`,
  },
  revenue_by_category: {
    flat: `SELECT category AS key, sum(unit_price::numeric * quantity::integer) AS revenue
           FROM staging.flat_sales WHERE ${SINGLE_VALUE_ROWS} GROUP BY category ORDER BY 1`,
    normalized: `SELECT c.name AS key, sum(i.quantity * i.unit_price) AS revenue
                 FROM order_items i
                 JOIN products p   ON p.org_id = i.org_id AND p.product_id = i.product_id
                 JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
                 WHERE i.org_id = $1 GROUP BY c.name ORDER BY 1`,
  },
  revenue_by_city: {
    flat: `SELECT customer_city AS key, sum(unit_price::numeric * quantity::integer) AS revenue,
                  count(DISTINCT customer_name) AS customers
           FROM staging.flat_sales WHERE ${SINGLE_VALUE_ROWS} GROUP BY customer_city ORDER BY 1`,
    normalized: `SELECT cu.city AS key, sum(i.quantity * i.unit_price) AS revenue, count(DISTINCT cu.customer_id) AS customers
                 FROM order_items i
                 JOIN orders o     ON o.org_id = i.org_id AND o.order_id = i.order_id
                 JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
                 WHERE i.org_id = $1 GROUP BY cu.city ORDER BY 1`,
  },
  customer_contacts: {
    flat: `SELECT customer_name AS key,
                  string_agg(DISTINCT customer_city, ' | ') AS cities, string_agg(DISTINCT customer_email, ' | ') AS emails
           FROM staging.flat_sales GROUP BY customer_name ORDER BY 1`,
    normalized: `SELECT name AS key, city AS cities, email AS emails FROM customers WHERE org_id = $1 ORDER BY 1`,
  },
};

// list_orders. $1 org, $2 from, $3 to, $4 customer (part of the name),
// $5 product (part of a name: orders with such a line), $6/$7 the last
// order of the previous page (date, id), $8 how many rows to fetch.
const LIST_ORDERS = `
  SELECT o.order_id, o.order_number, o.order_date::text AS order_date, cu.name AS customer,
         count(*) AS lines, sum(i.quantity) AS units, ${REVENUE} AS total
  ${FROM_LINES} ${WITH_CUSTOMERS}
  WHERE ${IN_PERIOD}
    AND ($4::text IS NULL OR position(lower($4::text) IN lower(cu.name)) > 0)
    AND ($5::text IS NULL OR EXISTS (
      SELECT 1 FROM order_items pi JOIN products pp ON pp.org_id = pi.org_id AND pp.product_id = pi.product_id
      WHERE pi.org_id = o.org_id AND pi.order_id = o.order_id AND position(lower($5::text) IN lower(pp.name)) > 0))
    AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::integer))
  GROUP BY o.order_id, o.order_number, o.order_date, cu.name
  ORDER BY o.order_date DESC, o.order_id DESC
  LIMIT $8`;

// get_sales_summary, one query per grouping. $1 org, $2 from, $3 to.
const SUMMARIES: Record<SummaryGroup, string> = {
  month: `
    SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS key,
           count(DISTINCT o.order_id) AS orders, sum(i.quantity) AS units, ${REVENUE} AS revenue
    ${FROM_LINES} WHERE ${IN_PERIOD}
    GROUP BY 1 ORDER BY 1`,
  product: `
    SELECT p.name AS key, count(DISTINCT o.order_id) AS orders, sum(i.quantity) AS units, ${REVENUE} AS revenue
    ${FROM_LINES} ${WITH_PRODUCTS} WHERE ${IN_PERIOD}
    GROUP BY p.name ORDER BY revenue DESC, p.name`,
  customer: `
    SELECT cu.name AS key, count(DISTINCT o.order_id) AS orders, sum(i.quantity) AS units, ${REVENUE} AS revenue
    ${FROM_LINES} ${WITH_CUSTOMERS} WHERE ${IN_PERIOD}
    GROUP BY cu.name ORDER BY revenue DESC, cu.name`,
};

// The tables describe_schema reports, in the order a reader should meet them.
const SCHEMA_TABLES = ["public.categories", "public.products", "public.customers", "public.orders", "public.order_items", "staging.flat_sales"];

export class SqlSalesRepository implements SalesRepository {
  constructor(
    private readonly db: TenantDatabase,
    private readonly organizationId: string,
  ) {}

  /** Every method's way in: one transaction with this company set. */
  private run<T>(work: (query: QueryFn) => Promise<T>): Promise<T> {
    return this.db.forTenant(this.organizationId, work);
  }

  describeSchema(): Promise<SchemaTable[]> {
    return this.run(async (query) => {
      // The catalog, not a hand-written copy, so the answer always matches the
      // migrations that actually ran. Structure only: no company's rows.
      const columns = await query(
        `SELECT table_schema || '.' || table_name AS table_name, column_name, data_type, is_nullable = 'YES' AS nullable
         FROM information_schema.columns
         WHERE table_schema || '.' || table_name = ANY($1::text[])
         ORDER BY table_schema, table_name, ordinal_position`,
        [SCHEMA_TABLES],
      );
      const constraints = await query(
        `SELECT n.nspname || '.' || t.relname AS table_name, c.conname AS name, c.contype AS kind, pg_get_constraintdef(c.oid) AS definition
         FROM pg_constraint c
         JOIN pg_class t     ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname || '.' || t.relname = ANY($1::text[]) AND c.contype IN ('p', 'f', 'u', 'c')
         ORDER BY 1, position(c.contype IN 'pufc'), c.conname`,
        [SCHEMA_TABLES],
      );
      const kinds = { p: "primary key", f: "foreign key", u: "unique", c: "check" } as const;
      return SCHEMA_TABLES.map((table) => ({
        name: table,
        description: TABLE_DESCRIPTIONS[table] ?? "",
        columns: columns
          .filter((c) => c.table_name === table)
          .map((c) => ({ name: String(c.column_name), type: String(c.data_type), nullable: Boolean(c.nullable) })),
        constraints: constraints
          .filter((c) => c.table_name === table)
          .map((c) => ({ name: String(c.name), kind: kinds[c.kind as keyof typeof kinds], definition: String(c.definition) })),
      })).filter((t) => t.columns.length > 0); // a table not created yet (migrations not run) is left out
    });
  }

  answer(question: BusinessQuestion, p: QuestionParameters): Promise<Answer> {
    return this.run(async (query) => {
      const rows = await query(`${PARAMETERS} ${QUESTIONS[question]}`, [this.organizationId, p.from ?? null, p.to ?? null, p.limit, p.customer ?? null]);
      return { question, rows: rows.map(plain) };
    });
  }

  compare(comparison: DesignComparison): Promise<DesignComparisonRows> {
    const { flat, normalized } = COMPARISONS[comparison];
    return this.run(async (query) => {
      // One connection runs one statement at a time, so these go in turn.
      const flatRows = await query(flat, []);
      const normalizedRows = await query(normalized, [this.organizationId]);
      const skipped =
        comparison === "customer_contacts" ? [{ n: 0 }] : await query(`SELECT count(*) AS n FROM staging.flat_sales WHERE NOT (${SINGLE_VALUE_ROWS})`, []);
      return { flat: flatRows.map(keyed), normalized: normalizedRows.map(keyed), flatRowsSkipped: Number(skipped[0]?.n ?? 0) };
    });
  }

  listOrders(f: OrderFilter): Promise<OrderPage> {
    return this.run(async (query) => {
      // Keyset pagination: "the next page starts after (date, id)", which stays
      // fast and stable however deep the model pages, unlike OFFSET. One row
      // more than asked tells us whether there's another page.
      const rows = await query(LIST_ORDERS, [
        this.organizationId,
        f.from ?? null,
        f.to ?? null,
        f.customer ?? null,
        f.product ?? null,
        f.after?.orderDate ?? null,
        f.after?.orderId ?? null,
        f.limit + 1,
      ]);
      const page = rows.slice(0, f.limit).map((r) => ({
        orderId: Number(r.order_id),
        orderNumber: String(r.order_number),
        orderDate: String(r.order_date),
        customer: String(r.customer),
        lines: Number(r.lines),
        units: Number(r.units),
        total: Number(r.total),
      }));
      const last = page.at(-1);
      return { orders: page, next: rows.length > f.limit && last ? { orderDate: last.orderDate, orderId: last.orderId } : undefined };
    });
  }

  summary(groupBy: SummaryGroup, period: { from?: string; to?: string }, limit: number): Promise<SalesSummary> {
    return this.run(async (query) => {
      const params = [this.organizationId, period.from ?? null, period.to ?? null];
      const groups = await query(SUMMARIES[groupBy], params);
      const [total] = await query(
        `SELECT count(DISTINCT o.order_id) AS orders, coalesce(sum(i.quantity), 0) AS units, coalesce(${REVENUE}, 0) AS revenue
         ${FROM_LINES} WHERE ${IN_PERIOD}`,
        params,
      );
      const rows = groups.map((r) => ({ key: String(r.key), orders: Number(r.orders), units: Number(r.units), revenue: Number(r.revenue) }));
      return {
        groupBy,
        // Months are few and read in order; products and customers are ranked, so the top ones.
        rows: groupBy === "month" ? rows : rows.slice(0, limit),
        groups: rows.length,
        total: { orders: Number(total.orders), units: Number(total.units), revenue: Number(total.revenue) },
      };
    });
  }

  catalog(): Promise<Catalog> {
    return this.run(async (query) => {
      const customers = await query(`SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 500`, [this.organizationId]);
      const products = await query(`SELECT name, list_price FROM products WHERE org_id = $1 ORDER BY name LIMIT 500`, [this.organizationId]);
      return {
        customers: customers.map((c) => String(c.name)),
        products: products.map((p) => ({ name: String(p.name), listPrice: Number(p.list_price) })),
      };
    });
  }

  createOrder(order: NewOrder): Promise<CreatedOrder> {
    // One transaction (forTenant): if any step fails, no order and no line is left behind.
    return this.run((query) => insertOrder(query, this.organizationId, order));
  }
}

/**
 * Records one order and its lines with the given query function, inside the
 * caller's transaction (create_order's, or a bulk import row's). Throws
 * NotFoundError for an unknown customer or product, the same whether it
 * doesn't exist or is another company's.
 */
export async function insertOrder(query: QueryFn, organizationId: string, order: NewOrder): Promise<CreatedOrder> {
  // The customer and products are looked up as this company. Another
  // company's customer is invisible here, so "not found" reads the same
  // whether it exists elsewhere or not at all: nothing leaks.
  const customers = await query(`SELECT customer_id, name FROM customers WHERE org_id = $1 AND lower(name) = lower($2)`, [organizationId, order.customer]);
  if (customers.length === 0) {
    throw new NotFoundError(`No customer named "${order.customer}" in your company. Check the spelling, or ask list_orders or answer_business_question (best_customers) for customer names.`);
  }
  if (customers.length > 1) throw new GuardrailError(`More than one customer is named "${order.customer}". Ask the user which one.`);
  const customer = customers[0];

  const wanted = order.lines.map((l) => l.product.toLowerCase());
  const products = await query(`SELECT product_id, name, list_price FROM products WHERE org_id = $1 AND lower(name) = ANY($2::text[])`, [organizationId, wanted]);
  const byName = new Map(products.map((p) => [String(p.name).toLowerCase(), p]));
  const missing = order.lines.filter((l) => !byName.has(l.product.toLowerCase())).map((l) => `"${l.product}"`);
  if (missing.length) {
    throw new NotFoundError(`No product named ${missing.join(", ")} in your company. Check the spelling, or ask answer_business_question (top_products) for product names.`);
  }

  // Order numbers run SO-0001, SO-0002, ... per company. Two orders created
  // at the same moment would both pick the same next number, so the
  // company's numbering is locked until this transaction ends.
  await query(`SELECT pg_advisory_xact_lock(hashtext('order_number:' || $1))`, [organizationId]);
  const [created] = await query(
    `INSERT INTO orders (org_id, order_number, customer_id, order_date)
     SELECT $1, 'SO-' || lpad((coalesce(max(substring(order_number FROM 4)::integer), 0) + 1)::text, 4, '0'), $2::integer, $3::date
     FROM orders WHERE org_id = $1 AND order_number ~ '^SO-[0-9]+$'
     RETURNING order_id, order_number, order_date`,
    [organizationId, customer.customer_id, order.orderDate],
  );

  // Each line copies the product's price NOW into unit_price: the price
  // this sale was made at, which later price changes must not rewrite
  // (the copy kept on purpose in step 05's design).
  const lines = await query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, $2, p.product_id, l.quantity, p.list_price
     FROM unnest($3::integer[], $4::integer[]) AS l(product_id, quantity)
     JOIN products p ON p.org_id = $1 AND p.product_id = l.product_id
     RETURNING product_id, quantity, unit_price`,
    [
      organizationId,
      created.order_id,
      order.lines.map((l) => byName.get(l.product.toLowerCase())!.product_id),
      order.lines.map((l) => l.quantity),
    ],
  );
  const nameById = new Map(products.map((p) => [Number(p.product_id), String(p.name)]));
  const out = lines.map((l) => {
    const unitPrice = Number(l.unit_price);
    return { product: nameById.get(Number(l.product_id)) ?? "", quantity: Number(l.quantity), unitPrice, lineTotal: round2(unitPrice * Number(l.quantity)) };
  });
  return {
    orderNumber: String(created.order_number),
    orderDate: String(created.order_date),
    customer: String(customer.name),
    lines: out,
    total: round2(out.reduce((sum, l) => sum + l.lineTotal, 0)),
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Postgres sends numeric and bigint as text (they can exceed a JS number); these are small, so make them numbers. */
function plain(row: Record<string, unknown>): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined) out[k] = null;
    else if (typeof v === "number") out[k] = v;
    else if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) && !/date|order_number|month/.test(k)) out[k] = Number(v);
    else out[k] = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  }
  return out;
}

function keyed(row: Record<string, unknown>): KeyedRow {
  const { key, ...rest } = plain(row);
  return { key: String(key), values: rest as Record<string, string | number> };
}
