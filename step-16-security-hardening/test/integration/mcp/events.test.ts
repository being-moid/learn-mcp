import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventConsumer } from "../../../src/application/services/event-consumer";
import type { EventMessage } from "../../../src/domain/events";
import { signWebhook } from "../../../src/domain/webhooks";
import { D1MembershipReader } from "../../../src/infrastructure/persistence/d1/d1-membership-reader";
import { MemoryEventRepository } from "../../../src/infrastructure/persistence/memory/memory-event-repository";
import { callTool, rpc } from "../helpers/mcp";
import { addMember, createAccount, issueAccessToken, registerClient } from "../helpers/oauth";

// Events (step 15), in the test runtime: create_order publishes to the real
// (local) events queue, the Worker's consumer logs it, and clients read it
// by events/poll, by webhook, or with list_recent_events. Webhook POSTs are
// caught by a stub of fetch for the hook's host (the UserState objects run in
// this same isolate).

const SECRET = `whsec_${btoa("0123456789abcdef0123456789abcdef")}`;
const HOOK = "https://hooks.example.test";

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((r) => setTimeout(r, 300));
  }
}

async function company(name: string) {
  const owner = await createAccount(`${name} Owner`);
  const client = await registerClient();
  const ownerToken = await issueAccessToken(owner, client);
  const member = await addMember(owner, `${name} Member`);
  const memberToken = await issueAccessToken(member, client, owner.organizationId);
  return { owner, ownerToken, member, memberToken };
}

const order = (token: string, quantity: number) => callTool("create_order", { customer: "Corner Market", lines: [{ product: "Olive Oil 1L", quantity }] }, token);
// events/* carry the event name in the Mcp-Name header too (the spec's routing headers).
const poll = (name: string, args: object, cursor: string | null, token: string) => rpc("events/poll", { name, arguments: args, cursor }, name, token);

/** Catches POSTs to the hook host; everything else goes through. */
function catchHooks() {
  const posts: Array<{ url: string; headers: Headers; body: string }> = [];
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(HOOK)) return real(input, init);
    posts.push({ url, headers: new Headers(init?.headers), body: String(init?.body) });
    return new Response("ok", { status: url.endsWith("/down") ? 503 : 200 });
  });
  return posts;
}

afterEach(() => vi.unstubAllGlobals());

describe("Events", () => {
  it("lists both event types, delivered by poll and webhook", async () => {
    const { result } = await rpc("events/list", {});
    expect(result.events.map((e: { name: string }) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    expect(result.events[0].delivery).toEqual(["poll", "webhook"]);
    expect(JSON.stringify(await rpc("server/discover", {}))).toContain("io.modelcontextprotocol/events");
  });

  it("poll: a null cursor starts from now; new orders then arrive, with the threshold crossing once", async () => {
    const a = await company("Poller");
    const start = (await poll("order.created", {}, null, a.memberToken)).result;
    expect(start).toMatchObject({ events: [], hasMore: false, nextPollMs: 30000 });
    const threshold = (await poll("sales.threshold_reached", { threshold: 30 }, null, a.memberToken)).result.cursor;

    await order(a.memberToken, 2); // 25.98 this month
    await order(a.memberToken, 1); // 38.97: crosses 30
    await order(a.memberToken, 1); // 51.96: already above, no second event

    const orders = await until(() => poll("order.created", {}, start.cursor, a.memberToken), (m) => m.result?.events.length >= 3);
    expect(orders.result.events.map((e: { data: { total: number } }) => e.data.total)).toEqual([25.98, 12.99, 12.99]);
    expect(orders.result.events[0].data).not.toHaveProperty("email");

    const crossed = (await poll("sales.threshold_reached", { threshold: 30 }, threshold, a.memberToken)).result;
    expect(crossed.events).toHaveLength(1);
    expect(crossed.events[0].data).toMatchObject({ total: 38.97, threshold: 30 });
    expect(crossed.events[0].eventId).toMatch(/~threshold-30$/);

    // Polling again from the cursor returned: nothing new.
    expect((await poll("order.created", {}, orders.result.cursor, a.memberToken)).result.events).toEqual([]);
  }, 40_000);

  it("one company never receives another company's events", async () => {
    const a = await company("Seller");
    const b = await company("Neighbour");
    const bStart = (await poll("order.created", {}, null, b.memberToken)).result.cursor;
    await order(a.memberToken, 3);
    await until(() => callTool("list_recent_events", {}, a.memberToken), (r) => r.structuredContent.events.length > 0);
    expect((await poll("order.created", {}, "seq:0", b.memberToken)).result.events).toEqual([]);
    expect((await poll("order.created", {}, bStart, b.memberToken)).result.events).toEqual([]);
    expect((await callTool("list_recent_events", {}, b.memberToken)).structuredContent.events).toEqual([]);
  }, 30_000);

  it("webhook: deliveries are signed (Standard Webhooks) and only reach subscribers in the same company", async () => {
    const posts = catchHooks();
    const a = await company("Hooked");
    const b = await company("Other");
    const sub = (await rpc("events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: `${HOOK}/a`, secret: SECRET }, ttlMs: 600000 }, "order.created", a.memberToken)).result;
    expect(sub.id).toMatch(/^sub_[0-9a-f]{16}$/);
    expect(Date.parse(sub.refreshBefore) - Date.now()).toBeLessThanOrEqual(600000);
    await rpc("events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: `${HOOK}/b`, secret: SECRET } }, "order.created", b.memberToken);

    await order(a.ownerToken, 1);
    await until(async () => posts.length, (n) => n >= 1);
    await new Promise((r) => setTimeout(r, 1000)); // give a wrong delivery time to show up
    expect(posts.map((p) => p.url)).toEqual([`${HOOK}/a`]);
    const [post] = posts;
    expect(post.headers.get("x-mcp-subscription-id")).toBe(sub.id);
    const expected = await signWebhook(SECRET, post.headers.get("webhook-id")!, Number(post.headers.get("webhook-timestamp")), post.body);
    expect(post.headers.get("webhook-signature")).toBe(expected);
    expect(JSON.parse(post.body)).toMatchObject({ name: "order.created", data: { total: 12.99 } });
  }, 40_000);

  it("refuses unsafe callback URLs and bad secrets", async () => {
    const a = await company("Careful");
    for (const url of ["http://hooks.example.test/x", "https://127.0.0.1/x", "https://localhost/x", "https://metadata.internal/x", "https://user:pw@hooks.example.test/x"]) {
      const res = await rpc("events/subscribe", { name: "order.created", delivery: { url, secret: SECRET } }, "order.created", a.memberToken);
      expect(res.error?.code, url).toBe(-32602);
    }
    const weak = await rpc("events/subscribe", { name: "order.created", delivery: { url: `${HOOK}/x`, secret: "whsec_c2hvcnQ=" } }, "order.created", a.memberToken);
    expect(weak.error?.code).toBe(-32602);
  });

  it("a duplicate delivery is ignored: logged once, POSTed once", async () => {
    const posts = catchHooks();
    const a = await company("Twice");
    await rpc("events/subscribe", { name: "order.created", delivery: { url: `${HOOK}/twice`, secret: SECRET } }, "order.created", a.memberToken);
    const repo = new MemoryEventRepository(a.owner.organizationId);
    const consumer = new EventConsumer({
      repositoryFor: async () => repo,
      memberships: new D1MembershipReader(env.AUTH_DB),
      webhooksFor: (orgId, userId) => env.USER_STATE.get(env.USER_STATE.idFromName(`org:${orgId}:user:${userId}`)) as never,
    });
    // The subscriber index lives in the repository; the real one was filled by events/subscribe.
    const realRepo = new MemoryEventRepository(a.owner.organizationId);
    for (const s of await realRepo.subscribers("order.created")) await repo.addSubscriber(s.userId, s.subscriptionId, "order.created", "");
    const message: EventMessage = {
      envelope: { orgId: a.owner.organizationId, userId: a.member.userId, requestId: "r" },
      eventId: "evt_dup_1",
      name: "order.created",
      data: { orderNumber: "SO-9999", customer: "Corner Market", total: 10, orderDate: "2026-12-01" },
      occurredAt: new Date().toISOString(),
    };
    const ack = () => {};
    await consumer.process([{ body: message, ack, retry: ack }]);
    await consumer.process([{ body: message, ack, retry: ack }]);
    expect((await repo.recent(10)).filter((e) => e.eventId === "evt_dup_1")).toHaveLength(1);
    expect(posts.filter((p) => p.url.endsWith("/twice"))).toHaveLength(1);
  }, 30_000);

  it("a subscriber removed from the company gets a terminated notice instead of events", async () => {
    const posts = catchHooks();
    const a = await company("Leaver");
    await rpc("events/subscribe", { name: "order.created", delivery: { url: `${HOOK}/leaver`, secret: SECRET } }, "order.created", a.memberToken);
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(a.member.userId, a.owner.organizationId).run();
    await order(a.ownerToken, 1);
    await until(async () => posts.length, (n) => n >= 1);
    expect(JSON.parse(posts[0].body)).toMatchObject({ type: "terminated" });
  }, 30_000);
});
