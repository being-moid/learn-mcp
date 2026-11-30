import { beforeAll, describe, expect, it } from "vitest";
import { accessToken, mcp, organizationsOf, registerClient, signUp, textOf, tool, type User } from "./lib/client.ts";
import { baseUrl, target } from "./lib/config.ts";

// The full end-to-end suite (step 18), against STAGING before every release:
// the deployed Worker with its own D1, KV, queues, Workflow, Durable Objects
// and Neon branch, over real HTTPS and the real OAuth flow, as Claude and
// ChatGPT reach it. Two tagged test companies, A (Owner and Member) and B
// (Owner), each built from a sign-up. The isolation tests run here on every
// release: one company never sees or touches the other's drafts, imports,
// reports, settings, members or events. Everything is deleted afterwards by
// e2e/cleanup.ts, whatever happens.
//
// New companies have no products or customers, so the suite checks what
// doesn't need seeded sales: drafts (Durable Object), imports (queue),
// reports (Workflow), settings (KV and Neon), roles, members, events.

if (target() !== "staging") throw new Error("The full suite writes test data, so it runs only against staging. Use smoke.e2e.ts for production.");

const s = {} as {
  client: string;
  ownerA: User; tokenA: string; orgA: string;
  ownerB: User; tokenB: string;
  member: User; tokenMember: string;
  importId: string; reportId: string;
};

beforeAll(async () => {
  s.client = await registerClient();
  s.ownerA = await signUp("owner-a");
  [s.orgA] = (await organizationsOf(s.ownerA)).map((o) => o.id);
  s.tokenA = await accessToken(s.ownerA, s.client);
  s.ownerB = await signUp("owner-b");
  s.tokenB = await accessToken(s.ownerB, s.client);
});

describe("the server", () => {
  it("refuses /mcp without a token, pointing at the sign-in metadata", async () => {
    const response = await fetch(`${baseUrl()}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");
  });

  it("lists the tools with their safety hints and the four widgets", async () => {
    const { message } = await mcp(s.tokenA, "tools/list");
    const tools = message.result.tools as Array<{ name: string; annotations: Record<string, unknown>; _meta?: { ui?: { resourceUri?: string } } }>;
    expect(tools.length).toBeGreaterThanOrEqual(30);
    for (const t of tools) expect(t.annotations, t.name).toMatchObject({ title: expect.any(String), readOnlyHint: expect.any(Boolean), destructiveHint: expect.any(Boolean) });
    const widgets = new Set(tools.map((t) => t._meta?.ui?.resourceUri).filter(Boolean));
    expect(widgets).toEqual(new Set(["ui://stockroom/orders-table.html", "ui://stockroom/sales-chart.html", "ui://stockroom/order-form.html", "ui://stockroom/task-status.html"]));
  });

  it("serves a widget as an MCP Apps resource", async () => {
    const { message } = await mcp(s.tokenA, "resources/read", { uri: "ui://stockroom/orders-table.html" }, "ui://stockroom/orders-table.html");
    expect(message.result.contents[0].mimeType).toContain("text/html");
  });

  it("gives each new company the default roles, and an empty order book", async () => {
    expect((await tool(s.tokenA, "list_roles")).structuredContent.roles.map((r: { name: string }) => r.name)).toEqual(["Owner", "Admin", "Member"]);
    expect((await tool(s.tokenA, "list_orders")).structuredContent.orders).toEqual([]);
  });
});

describe("isolation between companies", () => {
  it("keeps each user's draft order in their own Durable Object", async () => {
    expect((await tool(s.tokenA, "add_to_draft", { product: "Olive Oil 1L", quantity: 2, customer: "Corner Market" })).isError).toBeFalsy();
    expect((await tool(s.tokenA, "view_draft")).structuredContent.lines).toEqual([{ product: "Olive Oil 1L", quantity: 2 }]);
    expect((await tool(s.tokenB, "view_draft")).structuredContent.lines).toEqual([]);
  });

  it("keeps company settings apart", async () => {
    expect((await tool(s.tokenA, "update_company_settings", { currency: "EUR" })).isError).toBeFalsy();
    expect((await tool(s.tokenA, "get_company_settings")).structuredContent.currency).toBe("EUR");
    expect((await tool(s.tokenB, "get_company_settings")).structuredContent.currency).not.toBe("EUR");
  });

  it("runs an import through the queue, and another company can't read it", async () => {
    const started = await tool(s.tokenA, "bulk_import_orders", { csv: "customer,product,quantity\nNobody Ltd,No Such Product,1" });
    expect(started.isError).toBeFalsy();
    s.importId = started.structuredContent.importId;
    let status: any;
    for (let i = 0; i < 40; i++) {
      status = (await tool(s.tokenA, "get_import_status", { import_id: s.importId })).structuredContent;
      if (status.status === "done" || status.status === "refused") break;
      await new Promise((r) => setTimeout(r, 1500));
    }
    expect(status.status).toBe("done"); // the consumer ran; the row fails (no such customer) and says why
    expect(status.failedRows).toBe(1);
    const theirs = await tool(s.tokenB, "get_import_status", { import_id: s.importId });
    expect(theirs.isError).toBe(true);
  });

  it("starts the report Workflow, and another company can't read or approve it", async () => {
    const started = await tool(s.tokenA, "start_sales_report", { year: 2025 });
    expect(started.isError).toBeFalsy();
    s.reportId = started.structuredContent.reportId;
    expect((await tool(s.tokenA, "get_report_status", { report_id: s.reportId })).isError).toBeFalsy();
    expect((await tool(s.tokenB, "get_report_status", { report_id: s.reportId })).isError).toBe(true);
    expect((await tool(s.tokenB, "approve_report", { report_id: s.reportId })).isError).toBe(true);
  });

  it("never shows one company's events to another", async () => {
    expect((await tool(s.tokenB, "list_recent_events")).structuredContent.events).toEqual([]);
  });
});

describe("roles and removal", () => {
  it("a Member joins by invitation and has Member rights only", async () => {
    s.member = await signUp("member-a");
    const invited = await tool(s.tokenA, "invite_member", { email: s.member.email });
    expect(invited.isError).toBeFalsy();
    await s.member.browser.json("/api/auth/organization/accept-invitation", { invitationId: invited.structuredContent.invitationId });
    s.tokenMember = await accessToken(s.member, s.client, s.orgA);
    expect((await tool(s.tokenMember, "list_orders")).isError).toBeFalsy();
    const refused = await tool(s.tokenMember, "list_company_members");
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/members:read/);
  });

  it("another company's Owner can't remove A's member", async () => {
    const result = await tool(s.tokenB, "remove_member", { email: s.member.email });
    expect(result.isError ? textOf(result) : JSON.stringify(result.structuredContent)).toMatch(/not a member|isn't a member|no member|not found/i);
  });

  it("removing a member (after confirming) cuts them off on their next call", async () => {
    // The two-call confirmation (step 16): this client has no elicitation.
    const first = await tool(s.tokenA, "remove_member", { email: s.member.email });
    expect(first.structuredContent.confirmationRequired).toBe(true);
    const done = await tool(s.tokenA, "remove_member", { email: s.member.email, confirmation: first.structuredContent.confirmation });
    expect(done.structuredContent).toMatchObject({ removed: true });
    const after = await mcp(s.tokenMember, "tools/call", { name: "list_orders", arguments: {} }, "list_orders");
    expect(after.status).toBe(403);
  });
});
