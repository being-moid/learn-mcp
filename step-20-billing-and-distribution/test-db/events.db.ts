import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@neondatabase/serverless";
import { copyDemoSales, deleteCompanySales, setTenant } from "../db/lib/companies.ts";
import { connectToBranch } from "../db/lib/neon-branch.ts";
import { occurrencesFor } from "../src/domain/events";
import { SqlEventRepository } from "../src/infrastructure/persistence/neon/sql-event-repository";
import { appDatabase, TEST_BRANCH } from "./app-database";

// company_events (Neon migration 0015) on a real branch, as stockroom_app
// under RLS: an event is logged once, with the month's total as of its
// order, so the threshold crossing is pinned to one order.

const ORG = `events-${Date.now().toString(36)}`;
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
  await client.query("DELETE FROM company_events WHERE org_id = $1", [ORG]);
  await deleteCompanySales(client, ORG);
  await client.query("COMMIT");
  await client.end();
});

describe("SqlEventRepository", () => {
  it("logs each event once, with the month's running total as of that order", async () => {
    const repo = new SqlEventRepository(appDatabase(client), ORG);
    const msg = (n: string) => ({
      envelope: { orgId: ORG, userId: "u", requestId: "r" },
      eventId: `evt_${n}`,
      name: "order.created" as const,
      data: { orderNumber: n, customer: "x", total: 0, orderDate: "2026-11-25" },
      occurredAt: new Date().toISOString(),
    });
    // The last two demo orders of November: the second's total includes the first's.
    const [{ last, prev }] = (
      await appDatabase(client).forTenant(ORG, (q) =>
        q(`SELECT max(order_number) AS last, (SELECT max(order_number) FROM orders WHERE org_id = $1 AND order_number < (SELECT max(order_number) FROM orders WHERE org_id = $1)) AS prev FROM orders WHERE org_id = $1`, [ORG]),
      )
    ) as Array<{ last: string; prev: string }>;
    const a = await repo.record(msg(prev));
    const b = await repo.record(msg(last));
    const again = await repo.record(msg(last));
    expect(again.seq).toBe(b.seq);
    expect(b.data.monthTotal).toBeGreaterThan(a.data.monthTotal);
    expect((await repo.after(0, 10)).map((e) => e.eventId)).toEqual([`evt_${prev}`, `evt_${last}`]);
    // A threshold between the two totals is crossed by the second order only.
    const t = Math.round((a.data.monthTotal + 0.01) * 100) / 100;
    const withTotals = [a, b].map((e) => ({ ...e, data: { ...e.data, total: e === a ? a.data.monthTotal : b.data.monthTotal - a.data.monthTotal } }));
    expect(occurrencesFor("sales.threshold_reached", { threshold: t }, withTotals[0])).toEqual([]);
    expect(occurrencesFor("sales.threshold_reached", { threshold: t }, withTotals[1])).toHaveLength(1);
    expect(await new SqlEventRepository(appDatabase(client), `${ORG}-other`).latestSeq()).toBe(0);
  }, 60_000);
});
