import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { selectImportConsumer } from "../../src/composition";
import { billingPeriod } from "../../src/domain/billing";
import { signStripePayload } from "../../src/domain/stripe-signature";
import { companyObjectName } from "../../src/domain/tenant";
import { TEST_PRICES } from "../../src/infrastructure/persistence/memory/memory-billing";
import { callConfirmed, callTool, rpc } from "../integration/helpers/mcp";
import { addMember, BASE, createAccount, issueAccessToken, registerClient } from "../integration/helpers/oauth";

// Billing (step 20): plans, metering on every call, upgrades through Stripe
// Checkout (a fake Stripe here), and the webhook. The attack tests the step
// asks for are marked ATTACK. Stripe events are signed with the test-only
// secret in vitest.config.ts, exactly as Stripe signs them.

const WEBHOOK_SECRET = "whsec_test_only_for_vitest_never_used_in_production";
const HOST = new URL(BASE).host;
const URL_ELICITING = { "io.modelcontextprotocol/clientCapabilities": { elicitation: { url: {} } } };

async function company(name: string) {
  const owner = await createAccount(`${name} Owner`);
  const client = await registerClient();
  const ownerToken = await issueAccessToken(owner, client);
  const member = await addMember(owner, `${name} Member`);
  const memberToken = await issueAccessToken(member, client, owner.organizationId);
  return { owner, ownerToken, member, memberToken, orgId: owner.organizationId };
}

let eventSeq = 0;
const nextEventId = () => `evt_test_${Date.now()}_${++eventSeq}`;

/** Posts a Stripe event to the Worker's webhook, signed (or not). */
async function stripe(event: { id?: string; type: string; created?: number; object: Record<string, unknown> }, opts: { sign?: boolean; secret?: string } = {}) {
  const body = JSON.stringify({ id: event.id ?? nextEventId(), type: event.type, created: event.created ?? Math.floor(Date.now() / 1000), data: { object: event.object } });
  const headers: Record<string, string> = { host: HOST, "content-type": "application/json" };
  if (opts.sign !== false) headers["stripe-signature"] = await signStripePayload(body, opts.secret ?? WEBHOOK_SECRET);
  const res = await exports.default.fetch(`${BASE}/stripe/webhook`, { method: "POST", headers, body });
  return { status: res.status, body: await res.text() };
}

const paid = (sessionId: string, extra: Record<string, unknown> = {}) => ({
  type: "checkout.session.completed",
  object: { id: sessionId, payment_status: "paid", customer: "cus_test_1", subscription: `sub_test_${sessionId.slice(-12)}`, ...extra },
});

/** An Owner starts an upgrade (the fallback link, no elicitation) and returns the recorded Checkout session's ID. */
async function startUpgrade(token: string, plan: "pro" | "team" = "pro"): Promise<string> {
  const result = await callTool("upgrade_plan", { plan }, token);
  expect(result.isError, JSON.stringify(result)).toBeFalsy();
  return /cs_test_[a-f0-9]+/.exec(result.structuredContent.checkoutUrl)![0];
}

const planOf = async (token: string) => (await callTool("get_my_plan", {}, token)).structuredContent;
const meterOf = (orgId: string) => env.COMPANY_METER.get(env.COMPANY_METER.idFromName(companyObjectName({ orgId })));

afterEach(() => vi.restoreAllMocks());

describe("plans and usage", () => {
  it("a new company is on Free; every tool call counts, get_my_plan doesn't", async () => {
    const a = await company("Metered");
    await callTool("list_orders", {}, a.memberToken);
    await callTool("view_draft", {}, a.memberToken);
    const p = await planOf(a.memberToken);
    expect(p.plan).toMatchObject({ id: "free", name: "Free", priceUsdMonthly: 0 });
    expect(p.usage.find((u: { meter: string }) => u.meter === "tool_calls")).toMatchObject({ used: 2, limit: 1000 });
    expect(p.plans.map((x: { id: string }) => x.id)).toEqual(["free", "pro", "team"]);
    // A Member sees the plan but gets no upgrade links.
    expect(p.canManage).toBe(false);
    expect(p.plans.every((x: { upgradeUrl: string | null }) => x.upgradeUrl === null)).toBe(true);
    const owner = await planOf(a.ownerToken);
    expect(owner.canManage).toBe(true);
    expect(owner.plans.find((x: { id: string }) => x.id === "pro").upgradeUrl).toMatch(/\/billing\/checkout\?t=/);
  });

  it("at the limit, calls are refused with a recoverable message and an upgrade link; get_my_plan still works", async () => {
    const a = await company("Limited");
    await meterOf(a.orgId).take("tool_calls", 1000, 1000, billingPeriod()); // the month's calls, used up
    const refused = await callTool("list_orders", {}, a.ownerToken);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("Free plan includes 1,000 tool calls a month");
    expect(refused.content[0].text).toMatch(/\/billing\/checkout\?t=/);
    const member = await callTool("list_orders", {}, a.memberToken);
    expect(member.content[0].text).toContain("Ask an Owner or Admin");
    expect((await callTool("get_my_plan", {}, a.memberToken)).isError).toBeFalsy();
  });

  it("ATTACK: twenty calls at once can't go past the limit (the company's Durable Object counts one at a time)", async () => {
    const a = await company("Racing");
    const meter = meterOf(a.orgId);
    const period = billingPeriod();
    const decisions = await Promise.all(Array.from({ length: 20 }, () => meter.take("reports", 1, 10, period)));
    expect(decisions.filter((d) => d.allowed)).toHaveLength(10);
    expect((await meter.usage(period)).reports).toBe(10);

    // And through the tools: two calls left, twenty sent at once, two pass.
    await meter.take("tool_calls", 998, 1000, period);
    const results = await Promise.all(Array.from({ length: 20 }, () => callTool("database_status", {}, a.memberToken)));
    expect(results.filter((r) => !r.isError)).toHaveLength(2);
    expect((await meter.usage(period)).tool_calls).toBe(1000);
  }, 30_000);

  it("one company's usage never counts against another's", async () => {
    const a = await company("Heavy");
    const b = await company("Light");
    await meterOf(a.orgId).take("tool_calls", 1000, 1000, billingPeriod());
    expect((await callTool("list_orders", {}, a.memberToken)).isError).toBe(true);
    expect((await callTool("list_orders", {}, b.memberToken)).isError).toBeFalsy();
  });
});

describe("cost confirmation before a report", () => {
  it("asks before the month's last report, and refuses past the limit with an upgrade link", async () => {
    const a = await company("Reporter");
    for (const year of [2024, 2025]) expect((await callTool("start_sales_report", { year }, a.ownerToken)).structuredContent.reportId).toMatch(/^rep_/);
    const ask = await callTool("start_sales_report", { year: 2026 }, a.ownerToken);
    expect(ask.structuredContent).toMatchObject({ confirmationRequired: true });
    expect(ask.structuredContent.summary).toContain("uses 1 of the 3 reports your company's Free plan includes each month, and it's the last one left");
    const done = await callTool("start_sales_report", { year: 2026, confirmation: ask.structuredContent.confirmation }, a.ownerToken);
    expect(done.structuredContent.reportId).toMatch(/^rep_/);
    const over = await callTool("start_sales_report", { year: 2023 }, a.ownerToken);
    expect(over.isError).toBe(true);
    expect(over.content[0].text).toContain("3 sales reports a month");
  }, 30_000);

  it("asks with a form (elicitation) where the client supports it", async () => {
    const a = await company("FormReporter");
    await meterOf(a.orgId).take("reports", 2, 3, billingPeriod());
    const ELICITING = { "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } };
    const ask = (await rpc("tools/call", { name: "start_sales_report", arguments: { year: 2026 }, _meta: ELICITING }, "start_sales_report", a.ownerToken)).result;
    expect(ask.resultType).toBe("input_required");
    expect(ask.inputRequests.confirm.params.message).toContain("type REPORT");
  });
});

describe("upgrading", () => {
  it("ATTACK: a Member who isn't an Owner or Admin can't start an upgrade", async () => {
    const a = await company("Climber");
    const refused = await callTool("upgrade_plan", { plan: "pro" }, a.memberToken);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("Only an Owner or Admin");
  });

  it("an Owner gets Stripe's checkout as a URL-mode elicitation, or as a link without elicitation", async () => {
    const a = await company("Upgrader");
    const ask = (await rpc("tools/call", { name: "upgrade_plan", arguments: { plan: "pro" }, _meta: URL_ELICITING }, "upgrade_plan", a.ownerToken)).result;
    expect(ask.resultType).toBe("input_required");
    expect(ask.inputRequests.checkout).toMatchObject({ method: "elicitation/create", params: { mode: "url" } });
    expect(ask.inputRequests.checkout.params.url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
    expect(JSON.stringify(ask)).not.toMatch(/card number|cvc/i); // never a form for card details
    // The retry after opening it: not paid yet, so the plan hasn't changed.
    const retry = (
      await rpc("tools/call", { name: "upgrade_plan", arguments: { plan: "pro" }, _meta: URL_ELICITING, requestState: ask.requestState, inputResponses: { checkout: { action: "accept" } } }, "upgrade_plan", a.ownerToken)
    ).result;
    expect(retry.content[0].text).toContain("as soon as Stripe confirms the payment");
    expect((await planOf(a.ownerToken)).plan.id).toBe("free");

    const link = await callTool("upgrade_plan", { plan: "team" }, a.ownerToken);
    expect(link.content[0].text).toContain("open Stripe's secure checkout in the browser");
  });

  it("the plan changes only when Stripe's signed webhook says the payment went through", async () => {
    const a = await company("Payer");
    const session = await startUpgrade(a.ownerToken);
    expect((await stripe(paid(session), { sign: false })).status).toBe(400);
    expect((await stripe(paid(session), { secret: "whsec_someone_else" })).status).toBe(400);
    expect((await planOf(a.ownerToken)).plan.id).toBe("free");
    expect(await stripe(paid(session))).toEqual({ status: 200, body: "applied" });
    const p = await planOf(a.memberToken);
    expect(p.plan).toMatchObject({ id: "pro", priceUsdMonthly: 29 });
    expect(p.usage.find((u: { meter: string }) => u.meter === "tool_calls").limit).toBe(10000);
  });

  it("ATTACK: a webhook for company A's session can't change company B's plan, even when its metadata names B", async () => {
    const a = await company("Buyer");
    const b = await company("Freeloader");
    const session = await startUpgrade(a.ownerToken);
    await stripe(paid(session, { client_reference_id: b.orgId, metadata: { org_id: b.orgId, plan: "team" } }));
    expect((await planOf(a.ownerToken)).plan.id).toBe("pro");
    expect((await planOf(b.ownerToken)).plan.id).toBe("free");
    // A session the server never created changes nothing.
    expect((await stripe(paid("cs_test_made_up_by_an_attacker"))).body).toBe("unknown_session");
  });

  it("ATTACK: the same event delivered twice changes the plan once", async () => {
    const a = await company("Twice");
    const session = await startUpgrade(a.ownerToken);
    const event = { ...paid(session), id: nextEventId(), created: Math.floor(Date.now() / 1000) - 10 };
    expect((await stripe(event)).body).toBe("applied");
    // A newer change (to Team), then the first event again: it's recognised and ignored.
    await stripe({ type: "customer.subscription.updated", object: { id: `sub_test_${session.slice(-12)}`, status: "active", items: { data: [{ price: { id: TEST_PRICES.team }, current_period_end: 1893456000 }] } } });
    expect((await planOf(a.ownerToken)).plan.id).toBe("team");
    expect((await stripe(event)).body).toBe("duplicate");
    expect((await planOf(a.ownerToken)).plan.id).toBe("team");
  });

  it("ATTACK: an older event arriving after a newer one doesn't undo it", async () => {
    const a = await company("Ordered");
    const session = await startUpgrade(a.ownerToken);
    const now = Math.floor(Date.now() / 1000);
    await stripe({ ...paid(session), created: now - 60 });
    const sub = `sub_test_${session.slice(-12)}`;
    // Newer: cancelled. Older (sent late): an update back to an active Team plan.
    expect((await stripe({ type: "customer.subscription.deleted", created: now, object: { id: sub, status: "canceled" } })).body).toBe("applied");
    expect((await stripe({ type: "customer.subscription.updated", created: now - 30, object: { id: sub, status: "active", items: { data: [{ price: { id: TEST_PRICES.team } }] } } })).body).toBe("stale");
    expect((await planOf(a.ownerToken)).plan).toMatchObject({ id: "free" });
  });

  it("ATTACK: a cancellation while an import is queued stops it at its next run-time check", async () => {
    const a = await company("Cancelled");
    const session = await startUpgrade(a.ownerToken);
    const now = Math.floor(Date.now() / 1000);
    await stripe({ ...paid(session), created: now - 60 });
    // An import whose only row can't be read, so the tool queues nothing and
    // this test delivers the batch itself, after the cancellation.
    const started = (await callTool("bulk_import_orders", { csv: "customer,product,quantity\nCorner Market,Olive Oil 1L,not-a-number" }, a.memberToken)).structuredContent;
    await meterOf(a.orgId).take("import_rows", 1500, 20000, billingPeriod()); // fine on Pro, over Free's 1,000
    await stripe({ type: "customer.subscription.deleted", created: now, object: { id: `sub_test_${session.slice(-12)}`, status: "canceled" } });

    const acked = vi.fn();
    await selectImportConsumer().process([
      {
        body: { envelope: { orgId: a.orgId, userId: a.member.userId, requestId: "r-test" }, importId: started.importId, rows: [{ rowNumber: 3, customer: "Corner Market", product: "Olive Oil 1L", quantity: 1 }] },
        ack: acked,
        retry: () => {},
      },
    ]);
    expect(acked).toHaveBeenCalled();
    const status = (await callTool("get_import_status", { import_id: started.importId }, a.memberToken)).structuredContent;
    expect(status.status).toBe("refused");
    expect(status.refusedReason).toContain("Free plan has no import rows left this month");
  }, 30_000);
});

describe("the upgrade link (outside the chat)", () => {
  it("opens Stripe Checkout for the company and person it was made for, and records the session", async () => {
    const a = await company("Linked");
    const url = (await planOf(a.ownerToken)).plans.find((x: { id: string }) => x.id === "pro").upgradeUrl;
    const res = await exports.default.fetch(url, { headers: { host: HOST }, redirect: "manual" });
    expect(res.status).toBe(303);
    const location = res.headers.get("location")!;
    expect(location).toMatch(/^https:\/\/checkout\.stripe\.test\//);
    // The session was recorded for A: Stripe's webhook for it upgrades A.
    expect((await stripe(paid(/cs_test_[a-f0-9]+/.exec(location)![0]))).body).toBe("applied");
    expect((await planOf(a.ownerToken)).plan.id).toBe("pro");
  });

  it("refuses a changed link, and a link whose person was removed", async () => {
    const a = await company("Tampered");
    const url = new URL((await planOf(a.ownerToken)).plans.find((x: { id: string }) => x.id === "team").upgradeUrl);
    const changed = new URL(url);
    changed.searchParams.set("t", `${url.searchParams.get("t")}x`);
    expect((await exports.default.fetch(changed, { headers: { host: HOST }, redirect: "manual" })).status).toBe(400);

    // An Admin's link stops working once they're removed.
    const admin = await addMember(a.owner, "Soon Gone Admin");
    const client = await registerClient();
    const adminToken = await issueAccessToken(admin, client, a.orgId);
    const roles = (await callTool("list_roles", {}, a.ownerToken)).structuredContent.roles;
    await callConfirmed("assign_member_role", { email: admin.email, roleId: roles.find((r: { name: string }) => r.name === "Admin").id }, a.ownerToken);
    const adminLink = (await planOf(adminToken)).plans.find((x: { id: string }) => x.id === "pro").upgradeUrl;
    await callConfirmed("remove_member", { email: admin.email }, a.ownerToken);
    const res = await exports.default.fetch(adminLink, { headers: { host: HOST }, redirect: "manual" });
    expect(res.status).toBe(403);
  });

  it("serves the privacy policy and terms for the directories", async () => {
    for (const path of ["/privacy", "/terms"]) {
      const res = await exports.default.fetch(`${BASE}${path}`, { headers: { host: HOST } });
      expect(res.status, path).toBe(200);
      expect(await res.text()).toContain("Stockroom");
    }
  });
});
