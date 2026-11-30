import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callConfirmed, callTool, rpc } from "../integration/helpers/mcp";
import { addMember, addOrganization, browserPost, createAccount, issueAccessToken, registerClient, type TestAccount } from "../integration/helpers/oauth";

// The cross-tenant suite for Stockroom Inventory (step 21). Two companies,
// A and B, each with an Owner and a Staff member. Every test acts as A (or
// as someone who used to be in A) and tries to reach B's products, stock,
// suppliers, purchase orders, drafts, settings or people, or to keep a right
// it lost. It passes only if every attempt fails.
//
// This half runs in the Workers runtime against real auth (D1, OAuth tokens,
// the access check and the tenant context) with Neon replaced by the
// in-memory stand-in. The other half runs the real SQL under row-level
// security on a Neon branch: test-db/inventory.db.ts (`npm run test:db`).

interface Company {
  owner: TestAccount;
  ownerToken: string;
  member: TestAccount;
  memberToken: string;
}

async function company(name: string): Promise<Company> {
  const owner = await createAccount(`${name} Owner`);
  const client = await registerClient();
  const member = await addMember(owner, `${name} Member`);
  return {
    owner,
    ownerToken: await issueAccessToken(owner, client),
    member,
    memberToken: await issueAccessToken(member, client, owner.organizationId),
  };
}

const text = (result: { content: Array<{ text: string }> }) => result.content.map((c) => c.text).join("\n");

describe("cross-tenant: company A against company B", async () => {
  const a = await company("Alpha");
  const b = await company("Bravo");

  it("no tool takes a company, tenant or user ID as input", async () => {
    const { tools } = (await rpc("tools/list", {}, undefined, a.ownerToken)).result;
    expect(tools.length).toBeGreaterThan(20);
    for (const tool of tools) {
      const inputs = Object.keys(tool.inputSchema.properties ?? {});
      expect(inputs.filter((k) => /org|company|tenant|user_?id|member_?id/i.test(k)), tool.name).toEqual([]);
    }
  });

  it("A's new product and supplier never appear for B, by list or by SKU", async () => {
    await callTool("add_supplier", { name: "Alpha Only Supplies", lead_time_days: 3 }, a.ownerToken);
    expect((await callTool("add_product", { sku: "ALPHA-SECRET", name: "Alpha Secret Sauce", unit_cost: 4, reorder_point: 5, reorder_quantity: 10, supplier: "Alpha Only Supplies" }, a.ownerToken)).isError).toBeFalsy();
    const bStock = await callTool("list_stock", { search: "alpha" }, b.memberToken);
    expect(bStock.structuredContent.products).toEqual([]);
    expect((await callTool("get_product", { sku: "ALPHA-SECRET" }, b.memberToken)).isError).toBe(true);
    expect((await callTool("list_suppliers", {}, b.memberToken)).structuredContent.suppliers.map((s: { name: string }) => s.name)).not.toContain("Alpha Only Supplies");
    // B can't even order A's product from A's supplier: neither exists for B.
    expect((await callTool("create_purchase_order", { supplier: "Alpha Only Supplies", lines: [{ sku: "ALPHA-SECRET", quantity: 1 }] }, b.memberToken)).isError).toBe(true);
  });

  it("A's stock movements never change B's stock", async () => {
    const before = (await callTool("get_product", { sku: "OIL-1L" }, b.memberToken)).structuredContent.onHand;
    await callTool("record_stock_movement", { sku: "OIL-1L", kind: "sale", quantity: 5 }, a.memberToken);
    expect((await callTool("get_product", { sku: "OIL-1L" }, b.memberToken)).structuredContent.onHand).toBe(before);
  });

  it("A's purchase order is invisible to B: not listed, not readable, not approvable, not receivable", async () => {
    const po = (await callTool("create_purchase_order", { supplier: "Andalus Foods", lines: [{ sku: "OIL-1L", quantity: 48 }] }, a.memberToken)).structuredContent;
    expect(po.poNumber).toMatch(/^PO-\d+$/);
    expect((await callTool("list_purchase_orders", {}, b.ownerToken)).structuredContent.orders.map((o: { poNumber: string }) => o.poNumber)).not.toContain(po.poNumber);
    // B has its own numbering: the same number, if B has one, is B's own order, never A's.
    for (const tool of ["get_purchase_order", "approve_purchase_order", "receive_purchase_order"]) {
      const r = await callTool(tool, { po_number: po.poNumber }, b.ownerToken);
      if (!r.isError) expect(r.structuredContent.lines.map((l: { sku: string }) => l.sku)).not.toContain("ALPHA-SECRET");
      else expect(text(r)).toMatch(/No purchase order/);
    }
    expect((await callTool("get_purchase_order", { po_number: po.poNumber }, a.memberToken)).structuredContent.status).toBe("submitted");
  });

  it("an argument naming another company is ignored: the token decides", async () => {
    const r = await callTool("list_stock", { search: "alpha", orgId: b.owner.organizationId, organization_id: b.owner.organizationId } as never, a.memberToken);
    if (!r.isError) expect(r.structuredContent.products.map((p: { sku: string }) => p.sku)).toEqual(["ALPHA-SECRET"]);
  });

  it("purchase-order drafts belong to one user in one company", async () => {
    await callTool("add_to_po_draft", { sku: "RICE-5KG", quantity: 4 }, a.memberToken);
    expect((await callTool("view_po_draft", {}, a.memberToken)).structuredContent.lines).toEqual([{ sku: "RICE-5KG", quantity: 4 }]);
    expect((await callTool("view_po_draft", {}, a.ownerToken)).structuredContent.lines).toEqual([]);
    expect((await callTool("view_po_draft", {}, b.memberToken)).structuredContent.lines).toEqual([]);
  });

  it("settings are per company: A's change never reaches B, in the database or the cache", async () => {
    const before = await callTool("get_company_settings", {}, b.ownerToken); // fills B's cache entry
    expect(before.structuredContent.currency).toBe("USD");
    const changed = await callTool("update_company_settings", { currency: "eur", sales_threshold: 250 }, a.ownerToken);
    expect(changed.structuredContent).toMatchObject({ currency: "EUR", salesThreshold: 250 });

    expect((await callTool("get_company_settings", {}, a.memberToken)).structuredContent.currency).toBe("EUR");
    expect((await callTool("get_company_settings", {}, b.ownerToken)).structuredContent.currency).toBe("USD");
    // The cache keys are the tenant's own, and only these two exist for them.
    const keys = (await env.TENANT_CACHE.list({ prefix: "org:" })).keys.map((k) => k.name);
    expect(keys).toContain(`org:${a.owner.organizationId}:settings`);
    expect(keys).toContain(`org:${b.owner.organizationId}:settings`);
    expect(keys.every((k) => k.startsWith("org:") && k.split(":").length === 3)).toBe(true);
  });

  it("a member can read settings but not change them (403-style refusal)", async () => {
    const refused = await callTool("update_company_settings", { currency: "GBP" }, a.memberToken);
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain('"settings:manage" permission');
    expect((await callTool("get_company_settings", {}, a.ownerToken)).structuredContent.currency).not.toBe("GBP");
  });

  it("A's admin can't touch B's members: B's member is 'not a member' to A", async () => {
    const remove = await callConfirmed("remove_member", { email: b.member.email }, a.ownerToken);
    expect(remove.isError).toBe(true);
    expect(text(remove)).toContain("is a member of your organization");
    const assign = await callConfirmed("assign_member_role", { email: b.member.email, roleId: "anything" }, a.ownerToken);
    expect(assign.isError).toBe(true);
    // B's member still works.
    expect((await callTool("list_stock", {}, b.memberToken)).isError).toBeFalsy();
  });

  it("A can't switch to B: making B active is refused, and no token for B is issued", async () => {
    const setActive = await browserPost(a.owner, "/api/auth/organization/set-active", { organizationId: b.owner.organizationId });
    expect(setActive.ok).toBe(false);
    // With a second company of their own, A is sent to the picker; picking B fails.
    await addOrganization(a.owner, "Alpha Two");
    await expect(issueAccessToken(a.owner, await registerClient(), b.owner.organizationId)).rejects.toThrow();
  });

  it("list_my_companies shows only the caller's own companies, and says to reconnect to switch", async () => {
    const listed = await callTool("list_my_companies", {}, a.ownerToken);
    const names = listed.structuredContent.companies.map((c: { name: string }) => c.name);
    expect(names.some((n: string) => n.includes("Bravo"))).toBe(false);
    expect(listed.structuredContent.companies.find((c: { current: boolean }) => c.current)).toBeDefined();
    expect(text(listed)).toContain("reconnect");
  });

  it("a demoted admin loses admin tools on the next call, with the same token", async () => {
    const roles = (await callTool("list_roles", {}, a.ownerToken)).structuredContent.roles;
    const adminRole = roles.find((r: { builtin: string }) => r.builtin === "admin");
    const memberRole = roles.find((r: { builtin: string }) => r.builtin === "member");
    await callConfirmed("assign_member_role", { email: a.member.email, roleId: adminRole.id }, a.ownerToken);
    expect((await callTool("update_company_settings", { fiscal_year_start: 7 }, a.memberToken)).isError).toBeFalsy();

    await callConfirmed("assign_member_role", { email: a.member.email, roleId: memberRole.id }, a.ownerToken);
    const refused = await callTool("update_company_settings", { fiscal_year_start: 4 }, a.memberToken);
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain('"settings:manage" permission');
  });

  it("a removed member is refused on their next call, before any tool runs", async () => {
    expect((await callTool("list_stock", {}, b.memberToken)).isError).toBeFalsy();
    await callConfirmed("remove_member", { email: b.member.email }, b.ownerToken);
    // The access check answers before the MCP handler: HTTP 403, not_a_member.
    const after = await rpc("tools/call", { name: "list_stock", arguments: {} }, undefined, b.memberToken).then(
      () => "allowed",
      (e: Error) => e.message,
    );
    expect(after).toMatch(/^HTTP 403: .*not_a_member/);
  });
});
