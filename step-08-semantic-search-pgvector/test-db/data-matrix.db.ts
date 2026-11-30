import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@neondatabase/serverless";
import { copyDemoSales, deleteCompanySales, setTenant, SALES_TABLES } from "../db/lib/companies.ts";
import { connectToBranch } from "../db/lib/neon-branch.ts";
import { NotFoundError } from "../src/domain/errors";
import type { SalesRepository } from "../src/domain/ports/persistence/sales-repository";
import { BUSINESS_QUESTION_NAMES, DESIGN_COMPARISON_NAMES, SUMMARY_GROUP_NAMES, type NewOrder } from "../src/domain/sales";
import { SqlSalesRepository } from "../src/infrastructure/persistence/neon/sql-sales-repository";
import { inTenantTransaction, type TenantDatabase } from "../src/infrastructure/persistence/neon/tenant-database";
import { appDatabase, TEST_BRANCH } from "./app-database";

// The data matrix (book lesson 19.12): act as company A against every
// business table and every data tool, and find nothing of company B's.
//
// Two guards keep companies apart, so the matrix tests each ALONE, because a
// test of both together passes as long as either one works and can't tell
// you that the other has quietly broken:
//
//   1. The database alone: raw SQL as stockroom_app with A set and no WHERE
//      clause. Every table shows only A's rows; B's rows can't be changed;
//      no row can be written for B; with no company set, nothing is visible.
//   2. The code alone: every tool's SQL run as the owner, which has BYPASSRLS
//      on Neon, so the policies are out of the way and only the SQL's own
//      `org_id = $1` filters keep B out.
//   3. And positively: every tool, run as the Worker runs it, returns A's own
//      rows. A query that escaped forTenant would see nothing and fail here.
//
// A and B are copies of the demo company (same IDs, same names), plus one
// customer, product and order that only B has, and one customer only A has,
// so a leak shows up as a name that shouldn't be there.
//
// Then three bugs are planted, one at a time, and the matrix must report each.

const run = `matrix-${Date.now().toString(36)}`;
const A = `${run}-a`;
const B = `${run}-b`;
const ONLY_A = "Matrix Only A";
const ONLY_B = "Matrix Only B";
const PRODUCT_B = "Matrix Product B";

let client: Client;

/** Runs `work` as the owner in a transaction with `org` set (the owner skips RLS: the code alone). */
function ownerDatabase(c: Client): TenantDatabase {
  return { forTenant: (org, work) => inTenantTransaction(c, org, work) };
}

/** Planted bug 3: forgets set_config (as if a query ran outside forTenant). */
function noTenantDatabase(c: Client): TenantDatabase {
  return {
    forTenant: async (_org, work) => {
      await c.query("BEGIN");
      try {
        await c.query("SET LOCAL ROLE stockroom_app");
        const result = await work(async (text, params) => (await c.query(text, params)).rows);
        await c.query("COMMIT");
        return result;
      } catch (err) {
        await c.query("ROLLBACK");
        throw err;
      }
    },
  };
}

/** Planted bug 1: list_orders with its company filter left out. */
class NoWhereRepository extends SqlSalesRepository {
  constructor(
    private readonly database: TenantDatabase,
    private readonly org: string,
  ) {
    super(database, org);
  }
  override listOrders() {
    return this.database.forTenant(this.org, async (query) => {
      const rows = await query(
        `SELECT o.order_id, o.order_number, o.order_date::text AS order_date, cu.name AS customer, 1 AS lines, 1 AS units, 0 AS total
         FROM orders o JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
         ORDER BY o.order_date DESC, o.order_id DESC`,
        [],
      );
      return {
        orders: rows.map((r) => ({
          orderId: Number(r.order_id),
          orderNumber: String(r.order_number),
          orderDate: String(r.order_date),
          customer: String(r.customer),
          lines: 1,
          units: 1,
          total: 0,
        })),
      };
    });
  }
}

type RepositoryFactory = (db: TenantDatabase, org: string) => SalesRepository;
const realRepository: RepositoryFactory = (db, org) => new SqlSalesRepository(db, org);

interface MatrixOptions {
  repository?: RepositoryFactory;
  /** The TenantDatabase the Worker would use (for the positive checks). */
  app?: (c: Client) => TenantDatabase;
  /** SQL run (as the owner) inside layer 1's transaction before its checks, e.g. a weakened policy. */
  plantPolicy?: string;
}

/** Runs the whole matrix and returns what it found wrong (empty when the data stays apart). */
async function runMatrix(options: MatrixOptions = {}): Promise<string[]> {
  const repository = options.repository ?? realRepository;
  const failures: string[] = [];

  // ---- 1. The database alone ----
  await client.query("BEGIN");
  try {
    if (options.plantPolicy) await client.query(options.plantPolicy);
    await client.query("SET LOCAL ROLE stockroom_app");
    for (const { name } of SALES_TABLES) {
      // No company set: fail closed. (Once a setting has been used in a
      // session, "unset" reads as '' rather than NULL; both match no row.)
      await client.query("SELECT set_config('app.tenant_id', '', true)");
      const [unset] = (await client.query(`SELECT count(*)::int AS n FROM ${name}`)).rows;
      if (unset.n !== 0) failures.push(`database: ${name} shows ${unset.n} row(s) with no company set`);

      await setTenant(client, A);
      const [seen] = (await client.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE org_id <> $1)::int AS other FROM ${name}`, [A])).rows;
      if (seen.other !== 0) failures.push(`database: ${name} shows ${seen.other} row(s) of another company`);
      if (seen.n === 0) failures.push(`database: ${name} shows none of A's own rows`);

      const updated = await client.query(`UPDATE ${name} SET org_id = org_id WHERE org_id = $1`, [B]);
      if (updated.rowCount !== 0) failures.push(`database: A could update ${updated.rowCount} of B's ${name} rows`);

      // Moving one of A's rows to B must be refused by WITH CHECK (42501).
      await client.query("SAVEPOINT move");
      try {
        await client.query(`UPDATE ${name} SET org_id = $2 WHERE ctid = (SELECT ctid FROM ${name} WHERE org_id = $1 LIMIT 1)`, [A, B]);
        failures.push(`database: A could move a ${name} row to B`);
      } catch (err) {
        if ((err as { code?: string }).code !== "42501") failures.push(`database: moving a ${name} row to B wasn't refused by row-level security (got ${(err as { code?: string }).code})`);
      }
      await client.query("ROLLBACK TO SAVEPOINT move");
    }
    // Writing a brand-new row for B, in every table. (Moving a row isn't
    // enough to test WITH CHECK: Postgres also holds an updated row to the
    // policy's USING, so a weak WITH CHECK only shows on INSERT.) The values
    // are valid for B (its copy of the demo has these IDs), so the only thing
    // that may refuse them is row-level security.
    const inserts: Record<string, string> = {
      categories: "INSERT INTO categories (org_id, name) VALUES ($1, 'Planted')",
      products: "INSERT INTO products (org_id, name, category_id, list_price) VALUES ($1, 'Planted', 1, 1.00)",
      customers: "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Planted', 'planted@matrix.test', 'Austin')",
      orders: "INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, 'SO-PLANT', 1, '2026-11-01')",
      order_items: "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 1, 1.00)",
    };
    for (const [name, sql] of Object.entries(inserts)) {
      await client.query("SAVEPOINT insert_b");
      try {
        await client.query(sql, [B]);
        failures.push(`database: A could insert a ${name} row for B`);
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code !== "42501") failures.push(`database: inserting a ${name} row for B wasn't refused by row-level security (got ${code})`);
      }
      await client.query("ROLLBACK TO SAVEPOINT insert_b");
    }
  } finally {
    await client.query("ROLLBACK"); // nothing in layer 1 is kept, planted policy included
  }

  // ---- 2. The code alone (RLS out of the way) ----
  const leaks = (label: string, value: unknown) => {
    const text = JSON.stringify(value);
    for (const marker of [ONLY_B, PRODUCT_B, B]) if (text.includes(marker)) failures.push(`code: ${label} returned B's data (${marker})`);
  };
  const codeOnly = repository(ownerDatabase(client), A);
  for (const q of BUSINESS_QUESTION_NAMES) leaks(`answer ${q}`, await codeOnly.answer(q, { limit: 50, customer: "Matrix" }));
  for (const c of DESIGN_COMPARISON_NAMES) leaks(`compare ${c}`, (await codeOnly.compare(c)).normalized);
  leaks("list_orders", await codeOnly.listOrders({ limit: 50 }));
  leaks("list_orders by customer", await codeOnly.listOrders({ customer: "Matrix", limit: 50 }));
  leaks("list_orders by product", await codeOnly.listOrders({ product: "Matrix", limit: 50 }));
  for (const g of SUMMARY_GROUP_NAMES) leaks(`summary ${g}`, await codeOnly.summary(g, {}, 50));
  // B's customer and product must be "not found" to A, word for word like one that doesn't exist.
  const borrowing: Array<[string, NewOrder]> = [
    ["customer", { customer: ONLY_B, orderDate: "2026-11-28", lines: [{ product: "Olive Oil 1L", quantity: 1 }] }],
    ["product", { customer: ONLY_A, orderDate: "2026-11-28", lines: [{ product: PRODUCT_B, quantity: 1 }] }],
  ];
  for (const [what, order] of borrowing) {
    const error = await codeOnly.createOrder(order).catch((e) => e);
    if (!(error instanceof NotFoundError)) failures.push(`code: create_order could use B's ${what}`);
  }

  // ---- 3. Positive: as the Worker runs it, A sees its own rows ----
  const app = repository((options.app ?? appDatabase)(client), A);
  const mine = await app.listOrders({ customer: ONLY_A, limit: 5 });
  if (mine.orders.length !== 1) failures.push(`positive: list_orders found ${mine.orders.length} of A's own orders by ${ONLY_A}, expected 1`);
  const customers = await app.summary("customer", {}, 50);
  if (!customers.rows.some((r) => r.key === ONLY_A)) failures.push("positive: get_sales_summary is missing A's own customer");
  const best = await app.answer("best_customers", { limit: 50 });
  if (best.rows.length === 0) failures.push("positive: answer_business_question returned nothing for A");
  return failures;
}

beforeAll(async () => {
  client = await connectToBranch(TEST_BRANCH);
  await client.query("BEGIN");
  await copyDemoSales(client, A);
  await client.query(`INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, 'a@matrix.test', 'Austin')`, [A, ONLY_A]);
  await client.query(
    `INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT $1, 'SO-9001', customer_id, '2026-11-01' FROM customers WHERE org_id = $1 AND name = $2`,
    [A, ONLY_A],
  );
  await client.query(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, order_id, 1, 1, 1.00 FROM orders WHERE org_id = $1 AND order_number = 'SO-9001'`, [A]);
  await client.query("COMMIT");

  await client.query("BEGIN");
  await copyDemoSales(client, B);
  await client.query(`INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, 'b@matrix.test', 'Dallas')`, [B, ONLY_B]);
  await client.query(`INSERT INTO products (org_id, name, category_id, list_price) VALUES ($1, $2, 1, 9.99)`, [B, PRODUCT_B]);
  await client.query(
    `INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT $1, 'SO-9002', customer_id, '2026-11-02' FROM customers WHERE org_id = $1 AND name = $2`,
    [B, ONLY_B],
  );
  await client.query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, o.order_id, p.product_id, 2, 9.99 FROM orders o JOIN products p ON p.org_id = o.org_id AND p.name = $2
     WHERE o.org_id = $1 AND o.order_number = 'SO-9002'`,
    [B, PRODUCT_B],
  );
  await client.query("COMMIT");
});

afterAll(async () => {
  if (!client) return;
  for (const org of [A, B]) {
    await client.query("BEGIN");
    await deleteCompanySales(client, org);
    await client.query("COMMIT");
  }
  await client.end();
});

// Each run is a few hundred round trips to Neon, so give it time.
const MATRIX_TIMEOUT = 240_000;

describe("the data matrix", () => {
  it("finds nothing of company B's, in the database alone, the code alone, or the tools as the Worker runs them", async () => {
    expect(await runMatrix()).toEqual([]);
  }, MATRIX_TIMEOUT);

  it("catches planted bug 1: a tool query with no company filter", async () => {
    const found = await runMatrix({ repository: (db, org) => new NoWhereRepository(db, org) });
    expect(found).toContain("code: list_orders returned B's data (Matrix Only B)");
  }, MATRIX_TIMEOUT);

  it("catches planted bug 2: a policy without a real WITH CHECK", async () => {
    // A FOR ALL policy with no WITH CHECK reuses USING for writes, so the
    // realistic slip is a check that allows anything.
    const found = await runMatrix({
      plantPolicy: `DROP POLICY tenant_isolation ON orders;
                    CREATE POLICY tenant_isolation ON orders USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (true)`,
    });
    expect(found).toContain("database: A could insert a orders row for B");
  }, MATRIX_TIMEOUT);

  it("catches planted bug 3: a query run outside forTenant", async () => {
    const found = await runMatrix({ app: noTenantDatabase });
    expect(found).toContain(`positive: list_orders found 0 of A's own orders by ${ONLY_A}, expected 1`);
  }, MATRIX_TIMEOUT);
});

describe("what row-level security doesn't cover (book lesson 19.10)", () => {
  const one = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows;

  it("the connector role can't skip RLS, and neither role may TRUNCATE a business table", async () => {
    expect(await one("SELECT rolbypassrls FROM pg_roles WHERE rolname = 'stockroom_app'")).toEqual([{ rolbypassrls: false }]);
    for (const role of ["stockroom_app", "current_user"]) {
      for (const { name } of SALES_TABLES) {
        const [{ allowed }] = await one(`SELECT has_table_privilege(${role === "current_user" ? "current_user" : `'${role}'`}, $1, 'TRUNCATE') AS allowed`, [name]);
        expect(allowed, `${role} TRUNCATE ${name}`).toBe(false);
      }
    }
  });

  it("every business table has row-level security forced", async () => {
    const rows = await one(
      `SELECT relname, relrowsecurity AS enabled, relforcerowsecurity AS forced FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1) ORDER BY relname`,
      [SALES_TABLES.map((t) => t.name)],
    );
    expect(rows).toHaveLength(5);
    for (const r of rows) expect(r, String(r.relname)).toMatchObject({ enabled: true, forced: true });
  });

  it("the connector can't reach a SECURITY DEFINER function, a view that isn't security_invoker, or a materialized view", async () => {
    // A SECURITY DEFINER function runs as its owner, and a plain view reads as
    // its owner: both would read past the policies.
    expect(
      await one(`SELECT p.oid::regprocedure::text AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND has_function_privilege('stockroom_app', p.oid, 'EXECUTE')`),
    ).toEqual([]);
    expect(
      await one(`SELECT c.oid::regclass::text AS view FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE c.relkind IN ('v', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
                   AND has_table_privilege('stockroom_app', c.oid, 'SELECT')
                   AND (c.relkind = 'm' OR NOT coalesce('security_invoker=true' = ANY(c.reloptions), false))`),
    ).toEqual([]);
  });

  it("the connector can't change the schema or reach the read models", async () => {
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL ROLE stockroom_app");
      for (const sql of ["CREATE TABLE planted (id int)", "SELECT count(*) FROM organization_readmodel", "DELETE FROM orders WHERE false"]) {
        await client.query("SAVEPOINT s");
        const error = await client.query(sql).catch((e) => e);
        expect((error as { code?: string }).code, sql).toBe("42501");
        await client.query("ROLLBACK TO SAVEPOINT s");
      }
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
