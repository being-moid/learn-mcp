import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@neondatabase/serverless";
import { copyDemoSales, deleteCompanySales, setTenant } from "../db/lib/companies.ts";
import { connectToBranch } from "../db/lib/neon-branch.ts";
import { SqlImportRepository } from "../src/infrastructure/persistence/neon/sql-import-repository";
import { appDatabase, TEST_BRANCH } from "./app-database";

// imports and import_rows (Neon migration 0013) on a real branch, as
// stockroom_app under row-level security: each row creates its order once,
// however many times it's delivered, and a bad row is recorded with why.

const ORG = `imports-${Date.now().toString(36)}`;
let client: Client;

beforeAll(async () => {
  client = await connectToBranch(TEST_BRANCH);
  await client.query("BEGIN");
  await copyDemoSales(client, ORG);
  await client.query("COMMIT");
});

afterAll(async () => {
  if (!client) return;
  await client.query("BEGIN");
  await setTenant(client, ORG);
  await client.query("DELETE FROM imports WHERE org_id = $1", [ORG]);
  await deleteCompanySales(client, ORG);
  await client.query("COMMIT");
  await client.end();
});

describe("SqlImportRepository", () => {
  it("creates each row's order exactly once, records failures, and finishes the import", async () => {
    const repo = new SqlImportRepository(appDatabase(client), ORG);
    await repo.create("imp_dbtest0000000000001", "u-1", 3, [{ rowNumber: 3, error: "quantity isn't a number" }]);
    const good = { rowNumber: 1, customer: "Corner Market", product: "Olive Oil 1L", quantity: 2, orderDate: "2026-11-20" };
    const bad = { rowNumber: 2, customer: "Nobody Ltd", product: "Olive Oil 1L", quantity: 1 };
    const count = async () => (await appDatabase(client).forTenant(ORG, (q) => q("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [ORG])))[0].n as number;
    const before = await count();
    const first = await repo.applyRow("imp_dbtest0000000000001", good);
    expect(first.kind).toBe("done");
    expect(await repo.applyRow("imp_dbtest0000000000001", good)).toEqual({ kind: "already" }); // redelivered
    expect((await repo.applyRow("imp_dbtest0000000000001", bad)).kind).toBe("failed");

    const status = (await repo.status("imp_dbtest0000000000001"))!;
    expect(status).toMatchObject({ status: "done", totalRows: 3, doneRows: 1, failedRows: 2 });
    expect(status.failures.map((f) => f.rowNumber)).toEqual([2, 3]);
    expect(status.failures[0].error).toContain('No customer named "Nobody Ltd"');

    expect(await count()).toBe(before + 1); // one order, though the row was delivered twice
  }, 60_000);

  it("a refused import stays refused, and other companies can't see it", async () => {
    const repo = new SqlImportRepository(appDatabase(client), ORG);
    await repo.create("imp_dbtest0000000000002", "u-1", 2, []);
    await repo.markRefused("imp_dbtest0000000000002", "user removed");
    expect((await repo.status("imp_dbtest0000000000002"))!.status).toBe("refused");
    expect(await new SqlImportRepository(appDatabase(client), `${ORG}-other`).find("imp_dbtest0000000000002")).toBeNull();
  }, 60_000);
});
