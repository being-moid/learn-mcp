import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@neondatabase/serverless";
import { connectToBranch } from "../db/lib/neon-branch.ts";
import { SqlBillingRepository } from "../src/infrastructure/persistence/neon/sql-billing-repository";
import { appDatabase, TEST_BRANCH } from "./app-database";

// Billing (Neon migration 0016) on a real branch: the tools' role
// (stockroom_app) can read its own plan and record its own Checkout sessions
// but never change a plan or read Stripe's events; the webhook's role
// (stockroom_projector) can only call the two functions, which find the
// company from the stored session, apply an event once, and ignore older ones.

const RUN = Date.now().toString(36);
const A = `billing-a-${RUN}`;
const B = `billing-b-${RUN}`;
const SESSION = `cs_test_db${RUN}`;
const SUB = `sub_test_db${RUN}`;
let client: Client;

/** One statement as the webhook's role, in its own transaction. */
async function asProjector(sql: string, params: unknown[]) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL ROLE stockroom_projector");
    const { rows } = await client.query(sql, params);
    await client.query("COMMIT");
    return rows;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

const checkout = (eventId: string, created: number, session = SESSION) =>
  asProjector("SELECT * FROM billing_apply_checkout($1, $2, $3, $4, $5, $6)", [eventId, created, session, "cus_db", SUB, null]).then((r) => r[0]);
const subscription = (eventId: string, created: number, type: string, status: string, price: string | null) =>
  asProjector("SELECT * FROM billing_apply_subscription($1, $2, $3, $4, $5, $6, $7)", [eventId, created, type, SUB, status, price, null]).then((r) => r[0]);

beforeAll(async () => {
  client = await connectToBranch(TEST_BRANCH);
});

afterAll(async () => {
  if (!client) return;
  // As the owner (BYPASSRLS): remove only this run's rows.
  await client.query("DELETE FROM stripe_events WHERE event_id LIKE $1", [`evt_db${RUN}%`]);
  await client.query("DELETE FROM checkout_sessions WHERE org_id IN ($1, $2)", [A, B]);
  await client.query("DELETE FROM company_plans WHERE org_id IN ($1, $2)", [A, B]);
  await client.end();
});

describe("billing in Neon", () => {
  it("the tools' role reads the plans and its own plan, and records its own Checkout session", async () => {
    const repo = new SqlBillingRepository(appDatabase(client), A);
    expect((await repo.plans()).map((p) => p.id)).toEqual(["free", "pro", "team"]);
    expect(await repo.companyPlan()).toEqual({ planId: "free", status: "active", currentPeriodEnd: null });
    await repo.recordCheckout(SESSION, "user-a", "pro");
  });

  it("the tools' role can't change a plan, record a session for another company, or touch Stripe's events and functions", async () => {
    const db = appDatabase(client);
    await expect(db.forTenant(A, (q) => q("UPDATE company_plans SET plan_id = 'team' WHERE org_id = $1", [A]))).rejects.toThrow(/permission denied/);
    await expect(db.forTenant(A, (q) => q("INSERT INTO checkout_sessions (session_id, org_id, user_id, plan_id) VALUES ($1, $2, 'x', 'pro')", [`cs_test_other${RUN}`, B]))).rejects.toThrow(/row-level security/);
    await expect(db.forTenant(A, (q) => q("SELECT * FROM stripe_events", []))).rejects.toThrow(/permission denied/);
    await expect(db.forTenant(A, (q) => q("SELECT * FROM billing_apply_checkout('evt_x0000000', 1, 'cs_x000000', null, null, null)", []))).rejects.toThrow(/permission denied/);
  });

  it("the webhook's role can't read or write the tables directly", async () => {
    await expect(asProjector("SELECT * FROM company_plans", [])).rejects.toThrow(/permission denied/);
    await expect(asProjector("SELECT * FROM checkout_sessions", [])).rejects.toThrow(/permission denied/);
  });

  it("applies a paid Checkout to the company that created the session, once, and ignores older events", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(await checkout(`evt_db${RUN}1`, now - 100)).toMatchObject({ out_outcome: "applied", out_org_id: A, out_plan_id: "pro" });
    expect(await checkout(`evt_db${RUN}1`, now - 100)).toMatchObject({ out_outcome: "duplicate" });
    expect(await checkout(`evt_db${RUN}2`, now, `cs_test_unknown${RUN}`)).toMatchObject({ out_outcome: "unknown_session" });

    const repoA = new SqlBillingRepository(appDatabase(client), A);
    const repoB = new SqlBillingRepository(appDatabase(client), B);
    expect((await repoA.companyPlan()).planId).toBe("pro");
    expect((await repoB.companyPlan()).planId).toBe("free");

    expect(await subscription(`evt_db${RUN}3`, now, "customer.subscription.deleted", "canceled", null)).toMatchObject({ out_outcome: "applied", out_plan_id: "free" });
    expect(await subscription(`evt_db${RUN}4`, now - 50, "customer.subscription.updated", "active", null)).toMatchObject({ out_outcome: "stale" });
    expect(await repoA.companyPlan()).toMatchObject({ planId: "free", status: "canceled" });
  });
});
