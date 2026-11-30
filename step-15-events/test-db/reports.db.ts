import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@neondatabase/serverless";
import { copyDemoSales, deleteCompanySales, setTenant } from "../db/lib/companies.ts";
import { connectToBranch } from "../db/lib/neon-branch.ts";
import { summarize, totalsOf } from "../src/domain/reports";
import { SqlReportRepository } from "../src/infrastructure/persistence/neon/sql-report-repository";
import { appDatabase, TEST_BRANCH } from "./app-database";

// The report's SQL on a real branch, as stockroom_app under RLS: paging by
// whole orders gives the same totals as one big page, and a report moves
// running -> awaiting_approval -> published only in that order.

const ORG = `reports-${Date.now().toString(36)}`;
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
  await client.query("DELETE FROM reports WHERE org_id = $1", [ORG]);
  await deleteCompanySales(client, ORG);
  await client.query("COMMIT");
  await client.end();
});

describe("SqlReportRepository", () => {
  it("pages whole orders: small pages give the same report as one big page", async () => {
    const repo = new SqlReportRepository(appDatabase(client), ORG);
    const read = async (size: number) => {
      const pages = [];
      for (let after = 0; ; ) {
        const lines = await repo.linesPage("2026-01-01", "2027-01-01", after, size);
        if (!lines.length) break;
        pages.push(totalsOf(lines));
        after = Math.max(...lines.map((l) => l.orderId));
      }
      return summarize(2026, pages);
    };
    const big = await read(1000);
    const small = await read(40);
    expect(small).toEqual(big);
    expect(big.orders).toBeGreaterThan(100);
    expect(big.byMonth.every((m) => m.month.startsWith("2026-"))).toBe(true);
  }, 120_000);

  it("moves through its states in order only", async () => {
    const repo = new SqlReportRepository(appDatabase(client), ORG);
    await repo.create("rep_dbtest00000000000001", "u-1", 2026);
    await repo.create("rep_dbtest00000000000001", "u-1", 2026); // a retried step: no error, no second row
    await repo.publish("rep_dbtest00000000000001", "admin"); // not yet built: ignored
    expect((await repo.find("rep_dbtest00000000000001"))!.status).toBe("running");
    await repo.saveSummary("rep_dbtest00000000000001", summarize(2026, []));
    await repo.publish("rep_dbtest00000000000001", "admin");
    expect((await repo.find("rep_dbtest00000000000001"))!).toMatchObject({ status: "published", approvedBy: "admin" });
    expect(await new SqlReportRepository(appDatabase(client), `${ORG}-other`).find("rep_dbtest00000000000001")).toBeNull();
  }, 60_000);
});
