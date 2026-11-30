import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@neondatabase/serverless";
import { copyDemoSales, deleteCompanySales } from "../db/lib/companies.ts";
import { connectToBranch } from "../db/lib/neon-branch.ts";
import { SqlSalesRepository } from "../src/infrastructure/persistence/neon/sql-sales-repository";
import { DESIGN_COMPARISON_NAMES, type QuestionParameters } from "../src/domain/sales";
import { SalesService } from "../src/application/services/sales-service";
import type { Membership } from "../src/domain/entities/membership";
import type { TenantDatabase } from "../src/infrastructure/persistence/neon/tenant-database";
import { NotFoundError } from "../src/domain/errors";
import { appDatabase, TEST_BRANCH } from "./app-database";

// Runs the sales repository's real SQL against a Neon branch (step-08-dev
// unless NEON_BRANCH says otherwise), as stockroom_app under row-level
// security, the way the Worker runs it. Two throwaway companies are made for
// the run: one with a copy of the demo sales, one with nothing. Both are
// deleted at the end, whatever happened.

const run = `test-db-${Date.now().toString(36)}`;
const SEEDED = `${run}-seeded`;
const EMPTY = `${run}-empty`;

let client: Client;
let db: TenantDatabase;
const all: QuestionParameters = { limit: 25 };

beforeAll(async () => {
  client = await connectToBranch(TEST_BRANCH);
  db = appDatabase(client);
  await client.query("BEGIN");
  await copyDemoSales(client, SEEDED);
  await client.query("COMMIT");
});

afterAll(async () => {
  if (!client) return;
  for (const org of [SEEDED, EMPTY]) {
    await client.query("BEGIN");
    await deleteCompanySales(client, org);
    await client.query("COMMIT");
  }
  await client.end();
});

const seeded = () => new SqlSalesRepository(db, SEEDED);
const empty = () => new SqlSalesRepository(db, EMPTY);

describe("answer_business_question SQL", () => {
  it("monthly_revenue covers 12 months and adds up to the year's revenue", async () => {
    const { rows } = await seeded().answer("monthly_revenue", all);
    expect(rows).toHaveLength(12);
    expect(rows[0].month).toBe("2025-12");
    const total = rows.reduce((sum, r) => sum + Number(r.revenue), 0);
    expect(total).toBeCloseTo(37742.41, 2);
    expect(rows.reduce((sum, r) => sum + Number(r.orders), 0)).toBe(169);
  });

  it("average_order_value matches, and is zero (not an error) for a company with no sales", async () => {
    expect((await seeded().answer("average_order_value", all)).rows[0]).toEqual({ orders: 169, revenue: 37742.41, average_order_value: 223.33 });
    expect((await empty().answer("average_order_value", all)).rows[0]).toEqual({ orders: 0, revenue: 0, average_order_value: null });
  });

  it("ranks products and customers by revenue and honours the limit", async () => {
    const products = (await seeded().answer("top_products", { limit: 3 })).rows;
    expect(products).toHaveLength(3);
    expect(Number(products[0].revenue)).toBeGreaterThanOrEqual(Number(products[1].revenue));
    const customers = (await seeded().answer("best_customers", { limit: 25 })).rows;
    expect(customers).toHaveLength(14);
    expect(customers.find((c) => c.customer === "Corner Market")?.city).toBe("Round Rock");
  });

  it("filters by date: one month only", async () => {
    const { rows } = await seeded().answer("monthly_revenue", { from: "2026-03-01", to: "2026-03-31", limit: 10 });
    expect(rows.map((r) => r.month)).toEqual(["2026-03"]);
  });

  it("revenue_by_category and revenue_by_city add up to the total, with one city per customer", async () => {
    const categories = (await seeded().answer("revenue_by_category", all)).rows;
    expect(categories.map((r) => r.category).sort()).toEqual(["Beverages", "Household", "Pantry", "Personal care", "Snacks"]);
    expect(categories.reduce((s, r) => s + Number(r.revenue), 0)).toBeCloseTo(37742.41, 2);
    const cities = (await seeded().answer("revenue_by_city", all)).rows;
    expect(cities.reduce((s, r) => s + Number(r.customers), 0)).toBe(14);
    expect(cities.map((r) => r.city)).not.toContain("Austin");
  });

  it("customer_orders matches part of a name literally, newest first", async () => {
    const { rows } = await seeded().answer("customer_orders", { customer: "corner", limit: 50 });
    expect(rows.length).toBeGreaterThan(10);
    expect(new Set(rows.map((r) => r.customer))).toEqual(new Set(["Corner Market"]));
    expect(String(rows[0].order_date) >= String(rows.at(-1)!.order_date)).toBe(true);
    // A LIKE wildcard is just a character here: it matches nothing.
    expect((await seeded().answer("customer_orders", { customer: "%", limit: 50 })).rows).toEqual([]);
  });

  it("price_changes shows the Olive Oil price rise (the copy kept on purpose)", async () => {
    const { rows } = await seeded().answer("price_changes", all);
    expect(rows.filter((r) => r.product === "Olive Oil 1L").map((r) => r.sold_at)).toEqual([11.99, 12.99]);
  });

  it("inactive_customers finds Old Town Grocer, whose only order was in March", async () => {
    const { rows } = await seeded().answer("inactive_customers", { from: "2026-06-01", limit: 25 });
    expect(rows.find((r) => r.customer === "Old Town Grocer")?.last_order).toBe("2026-03-12");
  });

  it("largest_orders are sorted by value", async () => {
    const { rows } = await seeded().answer("largest_orders", { limit: 5 });
    expect(rows).toHaveLength(5);
    expect(Number(rows[0].revenue)).toBeGreaterThanOrEqual(Number(rows[4].revenue));
  });

  it("never shows one company another company's sales", async () => {
    for (const question of ["monthly_revenue", "top_products", "best_customers", "revenue_by_category", "revenue_by_city", "largest_orders", "price_changes", "inactive_customers"] as const) {
      expect((await empty().answer(question, all)).rows, question).toEqual([]);
    }
    expect((await empty().answer("customer_orders", { customer: "Corner", limit: 10 })).rows).toEqual([]);
  });
});

describe("compare_designs SQL", () => {
  it("total_revenue: the spreadsheet query has to skip the 7 two-product rows, so it comes out lower", async () => {
    const r = await seeded().compare("total_revenue");
    expect(r.flatRowsSkipped).toBe(7);
    expect(Number(r.normalized[0].values.revenue)).toBeCloseTo(37742.41, 2);
    expect(Number(r.flat[0].values.revenue)).toBeLessThan(37742.41);
  });

  it("customer_contacts: the spreadsheet gives Corner Market two cities and Bluebonnet two emails", async () => {
    const r = await seeded().compare("customer_contacts");
    expect(r.flat.find((x) => x.key === "Corner Market")?.values.cities).toBe("Austin | Round Rock");
    expect(r.flat.find((x) => x.key === "Bluebonnet Grocers")?.values.emails).toContain(" | ");
    expect(r.normalized.find((x) => x.key === "Corner Market")?.values.cities).toBe("Round Rock");
  });

  it("revenue_by_city: Austin appears in the spreadsheet but not in the normalized design", async () => {
    const r = await seeded().compare("revenue_by_city");
    expect(r.flat.map((x) => x.key)).toContain("Austin");
    expect(r.normalized.map((x) => x.key)).not.toContain("Austin");
  });

  it("only the caller's company is on the normalized side", async () => {
    const r = await empty().compare("revenue_by_category");
    expect(r.normalized).toEqual([]);
    expect(r.flat.length).toBeGreaterThan(0);
  });
});

describe("compare_designs findings, on the real data", () => {
  it("gives every comparison at least one finding, in words", async () => {
    const caller = { userId: "u", organizationId: SEEDED, permissions: ["sales:read"] } as unknown as Membership;
    const service = new SalesService(seeded(), caller);
    for (const comparison of DESIGN_COMPARISON_NAMES) {
      const { differences } = await service.compare(comparison);
      if (process.env.SHOW_FINDINGS) console.log(comparison, differences);
      expect(differences.length, comparison).toBeGreaterThan(0);
      expect(differences, comparison).not.toContain("Both designs give the same answer to this question.");
    }
  });
});

describe("describe_schema SQL", () => {
  it("lists the five tables and the spreadsheet, with keys that include org_id", async () => {
    const tables = await seeded().describeSchema();
    expect(tables.map((t) => t.name)).toEqual([
      "public.categories", "public.products", "public.customers", "public.orders", "public.order_items", "staging.flat_sales",
    ]);
    const items = tables.find((t) => t.name === "public.order_items")!;
    expect(items.constraints.find((c) => c.kind === "primary key")?.definition).toBe("PRIMARY KEY (org_id, order_id, product_id)");
    expect(items.constraints.filter((c) => c.kind === "foreign key").map((c) => c.definition)).toContain(
      "FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, order_id) ON DELETE CASCADE",
    );
    expect(items.columns.map((c) => c.name)).toEqual(["org_id", "order_id", "product_id", "quantity", "unit_price"]);
  });
});

describe("list_orders SQL", () => {
  it("pages through every order newest first, with no gaps or repeats", async () => {
    const seen: string[] = [];
    let after: { orderDate: string; orderId: number } | undefined;
    let pages = 0;
    do {
      const page = await seeded().listOrders({ limit: 50, after });
      seen.push(...page.orders.map((o) => o.orderNumber));
      after = page.next;
      pages++;
    } while (after && pages < 10);
    expect(pages).toBe(4); // 169 orders, 50 a page
    expect(seen).toHaveLength(169);
    expect(new Set(seen).size).toBe(169);
  });

  it("filters by customer and product, and totals each order", async () => {
    const corner = await seeded().listOrders({ customer: "corner", limit: 50 });
    expect(new Set(corner.orders.map((o) => o.customer))).toEqual(new Set(["Corner Market"]));
    const olive = await seeded().listOrders({ product: "olive oil", limit: 50 });
    expect(olive.orders.length).toBeGreaterThan(0);
    const all = await seeded().listOrders({ limit: 50 });
    expect(olive.orders.length).toBeLessThan(169);
    for (const o of all.orders) expect(o.total).toBeGreaterThan(0);
  });
});

describe("get_sales_summary SQL", () => {
  it("groups by month, product and customer, with the period's grand total", async () => {
    const months = await seeded().summary("month", {}, 10);
    expect(months.rows).toHaveLength(12); // months are never cut to the limit
    expect(months.total.revenue).toBeCloseTo(37742.41, 2);
    expect(months.total.orders).toBe(169);
    const products = await seeded().summary("product", {}, 3);
    expect(products.rows).toHaveLength(3);
    expect(products.groups).toBe(18);
    expect(products.rows[0].revenue).toBeGreaterThanOrEqual(products.rows[1].revenue);
    const empty_ = await empty().summary("customer", {}, 10);
    expect(empty_).toEqual({ groupBy: "customer", rows: [], groups: 0, total: { orders: 0, units: 0, revenue: 0 } });
  });
});

describe("create_order SQL", () => {
  it("records the order and its lines at today's list price, with the next order number", async () => {
    const created = await seeded().createOrder({
      customer: "corner market",
      orderDate: "2026-11-28",
      lines: [{ product: "Olive Oil 1L", quantity: 3 }, { product: "kettle chips 150g", quantity: 2 }],
    });
    expect(created.orderNumber).toBe("SO-0170");
    expect(created.customer).toBe("Corner Market");
    const olive = created.lines.find((l) => l.product === "Olive Oil 1L")!;
    expect(olive.unitPrice).toBe(12.99); // the list price now, not the 11.99 of older orders
    expect(created.total).toBeCloseTo(created.lines.reduce((s, l) => s + l.lineTotal, 0), 2);
    const page = await seeded().listOrders({ limit: 1 });
    expect(page.orders[0].orderNumber).toBe("SO-0170");
  });

  it("refuses an unknown customer or product and leaves nothing behind", async () => {
    const before = (await seeded().summary("month", {}, 1)).total.orders;
    await expect(seeded().createOrder({ customer: "Nobody Ltd", orderDate: "2026-11-28", lines: [{ product: "Olive Oil 1L", quantity: 1 }] })).rejects.toThrow(NotFoundError);
    await expect(seeded().createOrder({ customer: "Corner Market", orderDate: "2026-11-28", lines: [{ product: "Moon Rock", quantity: 1 }] })).rejects.toThrow(/Moon Rock/);
    expect((await seeded().summary("month", {}, 1)).total.orders).toBe(before);
  });

  it("can't see another company's customers: the same not-found as a customer that doesn't exist", async () => {
    const error = await empty().createOrder({ customer: "Corner Market", orderDate: "2026-11-28", lines: [{ product: "Olive Oil 1L", quantity: 1 }] }).catch((e) => e);
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.message).toBe('No customer named "Corner Market" in your company. Check the spelling, or ask list_orders or answer_business_question (best_customers) for customer names.');
  });
});
