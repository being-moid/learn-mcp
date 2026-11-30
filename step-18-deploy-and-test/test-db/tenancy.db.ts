import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@neondatabase/serverless";
import { copyDemoSales, deleteCompanySales, setTenant } from "../db/lib/companies.ts";
import { connectToBranch } from "../db/lib/neon-branch.ts";
import { TENANT_DATABASES } from "../db/lib/tenant-databases.ts";
import { BUSINESS_QUESTION_NAMES } from "../src/domain/sales";
import { SqlSalesRepository } from "../src/infrastructure/persistence/neon/sql-sales-repository";
import { SqlSettingsRepository } from "../src/infrastructure/persistence/neon/sql-settings-repository";
import { appDatabase, TEST_BRANCH } from "./app-database";

// The database half of the cross-tenant suite (test/tenancy/ has the auth
// half). Company A lives in the shared database, company B in the dedicated
// one (stockroom_enterprise), as the tenant router would place them. Each
// test acts as one company through the real repositories, as stockroom_app
// under row-level security, and must find nothing of the other.

const run = `tenancy-${Date.now().toString(36)}`;
const A = `${run}-shared`;
const B = `${run}-dedicated`;
const ONLY_A = "Tenancy Only A";
const ONLY_B = "Tenancy Only B";

let shared: Client;
let dedicated: Client;

async function seed(client: Client, org: string, marker: string): Promise<void> {
  await client.query("BEGIN");
  await copyDemoSales(client, org);
  await client.query(`INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, 'Austin')`, [org, marker, `${org}@tenancy.test`]);
  await client.query(
    `INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT $1, 'SO-8001', customer_id, '2026-11-01' FROM customers WHERE org_id = $1 AND name = $2`,
    [org, marker],
  );
  await client.query(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, order_id, 1, 1, 1.00 FROM orders WHERE org_id = $1 AND order_number = 'SO-8001'`, [org]);
  await client.query("COMMIT");
}

async function remove(client: Client, org: string): Promise<void> {
  await client.query("BEGIN");
  await deleteCompanySales(client, org);
  await client.query("DELETE FROM company_settings WHERE org_id = $1", [org]);
  await client.query("COMMIT");
}

beforeAll(async () => {
  shared = await connectToBranch(TEST_BRANCH, "neondb");
  dedicated = await connectToBranch(TEST_BRANCH, "stockroom_enterprise");
  await seed(shared, A, ONLY_A);
  await seed(dedicated, B, ONLY_B);
});

afterAll(async () => {
  if (shared) {
    await remove(shared, A);
    await shared.end();
  }
  if (dedicated) {
    await remove(dedicated, B);
    await dedicated.end();
  }
});

describe("shared-tier company A and dedicated-tier company B", () => {
  it("every tenant database is on the same migrations", async () => {
    const versions = await Promise.all(
      TENANT_DATABASES.map(async (t) => {
        const client = t.database === "neondb" ? shared : dedicated;
        return (await client.query("SELECT array_agg(name ORDER BY name) AS names FROM schema_migrations")).rows[0].names as string[];
      }),
    );
    expect(versions[0].length).toBeGreaterThanOrEqual(9);
    expect(versions[1]).toEqual(versions[0]);
  }, 60_000);

  it("A's tools, routed to the shared database, never return B's rows", async () => {
    const repo = new SqlSalesRepository(appDatabase(shared), A);
    const results = JSON.stringify([
      ...(await Promise.all(BUSINESS_QUESTION_NAMES.map((q) => repo.answer(q, { limit: 50, customer: "Tenancy" })))),
      await repo.listOrders({ limit: 50, customer: "Tenancy" }),
      await repo.summary("customer", {}, 50),
    ]);
    expect(results).toContain(ONLY_A);
    expect(results).not.toContain(ONLY_B);
  }, 120_000);

  it("B's tools, routed to its own database, see B and nothing of A", async () => {
    const repo = new SqlSalesRepository(appDatabase(dedicated), B);
    const page = await repo.listOrders({ customer: "Tenancy", limit: 10 });
    expect(page.orders.map((o) => o.customer)).toEqual([ONLY_B]);
  }, 60_000);

  it("a company sent to the wrong database finds nothing: its rows aren't there", async () => {
    expect((await new SqlSalesRepository(appDatabase(shared), B).listOrders({ limit: 5 })).orders).toEqual([]);
    expect((await new SqlSalesRepository(appDatabase(dedicated), A).listOrders({ limit: 5 })).orders).toEqual([]);
  }, 60_000);

  it("row-level security still holds inside the dedicated database: a query with no WHERE sees only B", async () => {
    await dedicated.query("BEGIN");
    try {
      await dedicated.query("SET LOCAL ROLE stockroom_app");
      await setTenant(dedicated, B);
      const [row] = (await dedicated.query("SELECT count(*)::int AS n, count(*) FILTER (WHERE org_id <> $1)::int AS other FROM orders", [B])).rows;
      expect(row.n).toBeGreaterThan(0);
      expect(row.other).toBe(0); // the demo company's rows are in this database too, and stay hidden
    } finally {
      await dedicated.query("ROLLBACK");
    }
  }, 60_000);

  it("settings are kept per company, in each company's own database", async () => {
    await new SqlSettingsRepository(appDatabase(shared), A).save({ currency: "EUR", fiscalYearStart: 4, salesThreshold: 500 }, "user-a");
    expect(await new SqlSettingsRepository(appDatabase(dedicated), B).get()).toBeNull();
    expect(await new SqlSettingsRepository(appDatabase(shared), B).get()).toBeNull();
    expect(await new SqlSettingsRepository(appDatabase(shared), A).get()).toMatchObject({ currency: "EUR", fiscalYearStart: 4, salesThreshold: 500 });
  }, 60_000);
});
