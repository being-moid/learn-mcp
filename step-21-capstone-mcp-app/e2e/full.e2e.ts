import { beforeAll, describe, expect, it } from "vitest";
import { accessToken, mcp, organizationsOf, registerClient, signUp, textOf, tool, type User } from "./lib/client.ts";
import { baseUrl, target } from "./lib/config.ts";

// Stockroom Inventory's end-to-end suite, against STAGING before a release:
// the deployed Worker with its own D1, KV, Durable Objects, Workflow and the
// Neon staging branch, over real HTTPS and the real OAuth flow. Two tagged
// test companies, A (Owner and Staff) and B (Owner). Everything a run
// creates in D1 is deleted by e2e/cleanup.ts; its inventory rows stay under
// the deleted company's ID, out of every other company's reach (RLS).

if (target() !== "staging") throw new Error("The full suite writes test data, so it runs only against staging. Use smoke.e2e.ts for production.");

const s = {} as { client: string; ownerA: User; tokenA: string; orgA: string; ownerB: User; tokenB: string; staff: User; tokenStaff: string; po: string };

beforeAll(async () => {
  s.client = await registerClient();
  s.ownerA = await signUp("owner-a");
  [s.orgA] = (await organizationsOf(s.ownerA)).map((o) => o.id);
  s.tokenA = await accessToken(s.ownerA, s.client);
  s.ownerB = await signUp("owner-b");
  s.tokenB = await accessToken(s.ownerB, s.client);
});

describe("Stockroom Inventory on staging", () => {
  it("refuses /mcp without a token and lists the tools and five screens", async () => {
    expect((await fetch(`${baseUrl()}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
    const { message } = await mcp(s.tokenA, "tools/list");
    const tools = message.result.tools as Array<{ name: string; _meta?: { ui?: { resourceUri?: string } } }>;
    expect(tools.length).toBeGreaterThanOrEqual(25);
    expect(new Set(tools.map((t) => t._meta?.ui?.resourceUri).filter(Boolean)).size).toBe(5);
  });

  it("a new company sets up a supplier and product, and stock moves through Neon", async () => {
    expect((await tool(s.tokenA, "add_supplier", { name: "E2E Supplies", lead_time_days: 2 })).isError).toBeFalsy();
    expect((await tool(s.tokenA, "add_product", { sku: "E2E-1", name: "E2E Widget", unit_cost: 3, reorder_point: 5, reorder_quantity: 10, supplier: "E2E Supplies" })).isError).toBeFalsy();
    expect((await tool(s.tokenA, "record_stock_movement", { sku: "E2E-1", kind: "count", quantity: 4 })).structuredContent.onHand).toBe(4);
    expect((await tool(s.tokenA, "list_stock", { low_only: true })).structuredContent.products.map((p: { sku: string }) => p.sku)).toEqual(["E2E-1"]);
  });

  it("company B sees none of A's catalogue or orders", async () => {
    expect((await tool(s.tokenB, "list_stock", {})).structuredContent.products).toEqual([]);
    expect((await tool(s.tokenB, "get_product", { sku: "E2E-1" })).isError).toBe(true);
  });

  it("Staff create an order, a Manager approves it, the Workflow sends it, and the delivery updates stock", async () => {
    s.staff = await signUp("staff-a");
    const invited = await tool(s.tokenA, "invite_member", { email: s.staff.email });
    await s.staff.browser.json("/api/auth/organization/accept-invitation", { invitationId: invited.structuredContent.invitationId });
    s.tokenStaff = await accessToken(s.staff, s.client, s.orgA);

    const po = await tool(s.tokenStaff, "create_purchase_order", { supplier: "E2E Supplies", lines: [{ sku: "E2E-1", quantity: 10 }] });
    s.po = po.structuredContent.poNumber;
    expect((await tool(s.tokenStaff, "approve_purchase_order", { po_number: s.po })).isError).toBe(true); // Staff can't approve
    expect((await tool(s.tokenA, "approve_purchase_order", { po_number: s.po })).structuredContent.status).toBe("approved"); // the Owner may
    let status = "";
    for (let i = 0; i < 30 && status !== "sent"; i++) {
      status = (await tool(s.tokenStaff, "get_purchase_order", { po_number: s.po })).structuredContent.status;
      if (status !== "sent") await new Promise((r) => setTimeout(r, 2000));
    }
    expect(status).toBe("sent");
    expect((await tool(s.tokenStaff, "receive_purchase_order", { po_number: s.po })).structuredContent.status).toBe("received");
    expect((await tool(s.tokenStaff, "get_product", { sku: "E2E-1" })).structuredContent.onHand).toBe(14);
  }, 120_000);

  it("cancelling asks first (the two-call fallback here), and Staff can't cancel", async () => {
    const po = (await tool(s.tokenStaff, "create_purchase_order", { supplier: "E2E Supplies", lines: [{ sku: "E2E-1", quantity: 1 }] })).structuredContent.poNumber;
    expect(textOf(await tool(s.tokenStaff, "cancel_purchase_order", { po_number: po }))).toContain("purchasing:approve");
    const first = await tool(s.tokenA, "cancel_purchase_order", { po_number: po });
    expect(first.structuredContent.confirmationRequired).toBe(true);
    expect((await tool(s.tokenA, "cancel_purchase_order", { po_number: po, confirmation: first.structuredContent.confirmation })).structuredContent.status).toBe("cancelled");
  }, 60_000);
});
