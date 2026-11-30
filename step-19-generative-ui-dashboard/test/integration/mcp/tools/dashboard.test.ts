import { describe, expect, it } from "vitest";
import { callTool } from "../../helpers/mcp";
import { addMember, createAccount, issueAccessToken, registerClient } from "../../helpers/oauth";

// The step 19 dashboard tools over MCP, as two users in two companies. The
// sales figures come from the in-memory stand-in (October and November 2026);
// drafts, imports and reports are each user's or company's own.

async function company(name: string) {
  const owner = await createAccount(`${name} Owner`);
  const client = await registerClient();
  const ownerToken = await issueAccessToken(owner, client);
  const member = await addMember(owner, `${name} Member`);
  const memberToken = await issueAccessToken(member, client, owner.organizationId);
  return { owner, ownerToken, client, member, memberToken };
}

describe("get_sales_kpis", () => {
  it("shows a month's KPIs with the change on the month before", async () => {
    const result = await callTool("get_sales_kpis", { month: "2026-11" });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.monthLabel).toBe("November 2026");
    const byId = Object.fromEntries(result.structuredContent.kpis.map((k: { id: string }) => [k.id, k]));
    expect(byId.revenue).toMatchObject({ value: 127.48, change: 196.5, format: "money" });
    expect(byId.orders).toMatchObject({ value: 3, change: 50, format: "count" });
    expect(result.content[0].text).toContain("Revenue: $127.48 (+196.5% vs October)");
  });

  it("without a month, falls back to the latest month with sales and says so", async () => {
    const result = await callTool("get_sales_kpis", {});
    expect(result.structuredContent.month <= new Date().toISOString().slice(0, 7)).toBe(true);
    if (result.structuredContent.month !== new Date().toISOString().slice(0, 7)) expect(result.structuredContent.note).toContain("No orders yet this month");
  });

  it("refuses a malformed month", async () => {
    expect((await callTool("get_sales_kpis", { month: "2026-13" })).isError).toBe(true);
  });
});

describe("show_sales_dashboard", () => {
  it("brings Neon figures, the user's draft, their imports and the company's reports together", async () => {
    const a = await company("Dash");
    await callTool("add_to_draft", { product: "Olive Oil 1L", quantity: 2, customer: "Corner Market" }, a.memberToken);
    const imp = (await callTool("bulk_import_orders", { csv: "customer,product,quantity\nCorner Market,Olive Oil 1L,1" }, a.memberToken)).structuredContent;
    const rep = (await callTool("start_sales_report", { year: 2026 }, a.ownerToken)).structuredContent;

    const dash = await callTool("show_sales_dashboard", {}, a.memberToken);
    expect(dash.isError).toBeFalsy();
    const d = dash.structuredContent;
    expect(d.kpis).toHaveLength(4);
    expect(d.monthly.map((m: { month: string }) => m.month)).toEqual(["2026-10", "2026-11"]);
    expect(d.latestOrders.length).toBeGreaterThan(0);
    expect(d.draft).toEqual({ customer: "Corner Market", lines: [{ product: "Olive Oil 1L", quantity: 2 }] });
    expect(d.imports.map((i: { importId: string }) => i.importId)).toEqual([imp.importId]);
    expect(d.reports.map((r: { reportId: string }) => r.reportId)).toContain(rep.reportId);
    // Company text in it is marked as data (step 16).
    expect(dash._meta?.["io.stockroom/untrusted-data"]).toBe(true);
    expect(dash.content[0].text).toContain("Draft: 1 line(s) for Corner Market");
  }, 30_000);

  it("shows each user only their own draft and imports, and each company only its own reports", async () => {
    const a = await company("Mine");
    const b = await company("Theirs");
    await callTool("add_to_draft", { product: "Olive Oil 1L", quantity: 1 }, a.memberToken);
    await callTool("bulk_import_orders", { csv: "customer,product,quantity\nCorner Market,Olive Oil 1L,1" }, a.memberToken);
    await callTool("start_sales_report", { year: 2026 }, a.ownerToken);

    // Same company, other user: the company's report, but not the member's draft or import.
    const owner = (await callTool("show_sales_dashboard", {}, a.ownerToken)).structuredContent;
    expect(owner.draft.lines).toEqual([]);
    expect(owner.imports).toEqual([]);
    expect(owner.reports).toHaveLength(1);
    // Another company: none of it.
    const other = (await callTool("show_sales_dashboard", {}, b.ownerToken)).structuredContent;
    expect(other.draft.lines).toEqual([]);
    expect(other.imports).toEqual([]);
    expect(other.reports).toEqual([]);
  }, 30_000);

  it("leaves out the draft for a user who can't write orders", async () => {
    const a = await company("Viewer");
    const viewer = await callTool("create_role", { name: "Viewer", permissions: ["sales:read"] }, a.ownerToken);
    const first = await callTool("assign_member_role", { email: a.member.email, roleId: viewer.structuredContent.id }, a.ownerToken);
    await callTool("assign_member_role", { email: a.member.email, roleId: viewer.structuredContent.id, confirmation: first.structuredContent.confirmation }, a.ownerToken);
    const dash = await callTool("show_sales_dashboard", {}, a.memberToken);
    expect(dash.isError).toBeFalsy();
    expect(dash.structuredContent.draft).toBeNull();
  }, 30_000);
});
