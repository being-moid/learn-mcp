import { describe, expect, it } from "vitest";
import { callConfirmed, callTool, rpc } from "../helpers/mcp";
import { addMember, createAccount, issueAccessToken, registerClient } from "../helpers/oauth";

// Stockroom Inventory's tools over MCP (step 21), as Staff and a Manager in
// one company, against the in-memory stand-in for Neon (each company starts
// with the sample catalogue: OIL-1L and FLOUR-2KG are low).

async function company(name: string) {
  const owner = await createAccount(`${name} Owner`);
  const client = await registerClient();
  const ownerToken = await issueAccessToken(owner, client);
  const staff = await addMember(owner, `${name} Staff`);
  const staffToken = await issueAccessToken(staff, client, owner.organizationId);
  const manager = await addMember(owner, `${name} Manager`);
  const managerToken = await issueAccessToken(manager, client, owner.organizationId);
  const roles = (await callTool("list_roles", {}, ownerToken)).structuredContent.roles;
  await callConfirmed("assign_member_role", { email: manager.email, roleId: roles.find((r: { name: string }) => r.name === "Manager").id }, ownerToken);
  return { owner, ownerToken, staff, staffToken, manager, managerToken };
}

const until = async <T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 15_000): Promise<T> => {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((r) => setTimeout(r, 300));
  }
};

describe("stock", () => {
  it("lists stock with low items first, and finds one product with its history", async () => {
    const a = await company("Stocky");
    const { products } = (await callTool("list_stock", {}, a.staffToken)).structuredContent;
    expect(products.slice(0, 2).map((p: { sku: string }) => p.sku).sort()).toEqual(["FLOUR-2KG", "OIL-1L"]);
    expect(products.find((p: { sku: string }) => p.sku === "OIL-1L")).toMatchObject({ onHand: 12, reorderPoint: 20, low: true, supplier: "Andalus Foods" });
    expect((await callTool("list_stock", { low_only: true, supplier: "Valley Grains" }, a.staffToken)).structuredContent.products.map((p: { sku: string }) => p.sku)).toEqual(["FLOUR-2KG"]);
    const p = (await callTool("get_product", { sku: "oil-1l" }, a.staffToken)).structuredContent;
    expect(p.recent[0]).toMatchObject({ kind: "count", reference: "opening stock" });
  });

  it("records sales, receipts, adjustments and counts, and never goes below zero", async () => {
    const a = await company("Mover");
    const r = (kind: string, quantity: number) => callTool("record_stock_movement", { sku: "RICE-5KG", kind, quantity }, a.staffToken);
    expect((await r("sale", 5)).structuredContent.onHand).toBe(30);
    expect((await r("receipt", 10)).structuredContent.onHand).toBe(40);
    expect((await r("adjustment", -2)).structuredContent.onHand).toBe(38);
    expect((await r("count", 36)).structuredContent.onHand).toBe(36);
    expect((await r("sale", 100)).content[0].text).toContain("below zero");
    const history = (await callTool("get_product", { sku: "RICE-5KG" }, a.staffToken)).structuredContent.recent;
    expect(history.slice(0, 4).map((m: { kind: string; quantity: number }) => [m.kind, m.quantity])).toEqual([["count", -2], ["adjustment", -2], ["receipt", 10], ["sale", -5]]);
  });

  it("only managers change the catalogue", async () => {
    const a = await company("Catalogue");
    expect((await callTool("add_product", { sku: "SALT-1KG", name: "Sea Salt 1kg", unit_cost: 1.2 }, a.staffToken)).content[0].text).toContain('"products:manage" permission');
    expect((await callTool("add_product", { sku: "SALT-1KG", name: "Sea Salt 1kg", unit_cost: 1.2, reorder_point: 10, reorder_quantity: 24, supplier: "Valley Grains" }, a.managerToken)).structuredContent).toMatchObject({ onHand: 0, low: true });
    expect((await callTool("add_product", { sku: "salt-1kg", name: "Again", unit_cost: 1 }, a.managerToken)).content[0].text).toContain("already exists");
    expect((await callTool("update_product", { sku: "SALT-1KG", reorder_point: 0 }, a.managerToken)).structuredContent.low).toBe(true); // 0 on hand is still at the point
  });
});

describe("purchasing", () => {
  it("the reorder form suggests enough to get back above the reorder point, per supplier", async () => {
    const a = await company("Reorder");
    const form = (await callTool("open_reorder_form", {}, a.staffToken)).structuredContent;
    const andalus = form.groups.find((g: { supplier: string }) => g.supplier === "Andalus Foods");
    expect(andalus.lines).toEqual([{ sku: "OIL-1L", name: "Olive Oil 1L", onHand: 12, reorderPoint: 20, quantity: 48, unitCost: 6.5 }]);
    expect(form.suppliers).toEqual(["Andalus Foods", "Valley Grains"]);
  });

  it("a submitted order is approved by a manager, sent by the Workflow, and received into stock", async () => {
    const a = await company("Flow");
    const created = (await callTool("create_purchase_order", { supplier: "Andalus Foods", lines: [{ sku: "OIL-1L", quantity: 48 }], note: "Weekly top-up" }, a.staffToken)).structuredContent;
    expect(created).toMatchObject({ status: "submitted", total: 312, nextActions: [] });
    expect(created.expectedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const asManager = (await callTool("get_purchase_order", { po_number: created.poNumber }, a.managerToken)).structuredContent;
    expect(asManager.nextActions).toEqual(["approve_purchase_order", "reject_purchase_order", "cancel_purchase_order"]);

    await callTool("approve_purchase_order", { po_number: created.poNumber }, a.managerToken);
    // The Workflow re-checks the approver and marks it sent.
    const sent = await until(() => callTool("get_purchase_order", { po_number: created.poNumber }, a.staffToken), (r) => r.structuredContent.status === "sent");
    expect(sent.structuredContent.status).toBe("sent");
    expect(sent.structuredContent.activity.map((x: { event: string }) => x.event)).toEqual(["submitted", "approved", "sent"]);

    const received = (await callTool("receive_purchase_order", { po_number: created.poNumber }, a.staffToken)).structuredContent;
    expect(received.status).toBe("received");
    expect((await callTool("get_product", { sku: "OIL-1L" }, a.staffToken)).structuredContent).toMatchObject({ onHand: 60, low: false });
    // Received once only.
    expect((await callTool("receive_purchase_order", { po_number: created.poNumber }, a.staffToken)).content[0].text).toContain("is received");
  }, 30_000);

  it("a rejection ends the order with the reason; numbering is per company", async () => {
    const a = await company("Rejects");
    const po = (await callTool("create_purchase_order", { supplier: "Valley Grains", lines: [{ sku: "FLOUR-2KG", quantity: 30 }] }, a.staffToken)).structuredContent;
    expect(po.poNumber).toBe("PO-1001");
    const rejected = (await callTool("reject_purchase_order", { po_number: po.poNumber, reason: "We have flour coming from the other supplier" }, a.managerToken)).structuredContent;
    expect(rejected.status).toBe("rejected");
    expect(rejected.activity.at(-1)).toMatchObject({ event: "rejected", detail: "We have flour coming from the other supplier" });
    expect((await callTool("list_purchase_orders", { status: "rejected" }, a.staffToken)).structuredContent.orders).toHaveLength(1);
  });

  it("the draft builds an order over several messages, then submits it", async () => {
    const a = await company("Drafter");
    await callTool("add_to_po_draft", { sku: "OIL-1L", quantity: 6 }, a.staffToken);
    await callTool("add_to_po_draft", { sku: "TOM-400", quantity: 24 }, a.staffToken);
    await callTool("add_to_po_draft", { sku: "OIL-1L", quantity: 6 }, a.staffToken);
    const draft = (await callTool("set_po_draft_quantity", { sku: "TOM-400", quantity: 48 }, a.staffToken)).structuredContent;
    expect(draft).toMatchObject({ supplier: "Andalus Foods", lines: [{ sku: "OIL-1L", quantity: 12 }, { sku: "TOM-400", quantity: 48 }] });
    expect((await callTool("add_to_po_draft", { sku: "NOPE-1", quantity: 1 }, a.staffToken)).content[0].text).toContain("No product with SKU NOPE-1");
    const po = await rpc("tools/call", { name: "submit_po_draft", arguments: {} }, "submit_po_draft", a.staffToken);
    expect(po.result.structuredContent).toMatchObject({ status: "submitted", supplier: "Andalus Foods", total: 12 * 6.5 + 48 * 0.7 });
    expect((await callTool("view_po_draft", {}, a.staffToken)).structuredContent.lines).toEqual([]);
  });
});

describe("dashboard and screens", () => {
  it("summarises stock value, low items and orders awaiting approval", async () => {
    const a = await company("Glance");
    await callTool("create_purchase_order", { supplier: "Andalus Foods", lines: [{ sku: "OIL-1L", quantity: 48 }] }, a.staffToken);
    const d = (await callTool("inventory_dashboard", {}, a.staffToken)).structuredContent;
    expect(d).toMatchObject({ products: 4, lowCount: 2, awaitingApproval: 1, overdue: 0 });
    expect(d.stockValue).toBeCloseTo(12 * 6.5 + 35 * 9.8 + 8 * 2.4 + 120 * 0.7, 2);
    expect(d.low.map((l: { sku: string }) => l.sku)).toEqual(["OIL-1L", "FLOUR-2KG"]); // furthest below its reorder point first
  });

  it("each screen is linked from its tools and served as an MCP Apps resource with no data in it", async () => {
    const { tools } = (await rpc("tools/list", {})).result;
    const links: Record<string, string> = {
      list_stock: "stock-table",
      open_reorder_form: "reorder-form",
      create_purchase_order: "po-card",
      get_purchase_order: "po-card",
      approve_purchase_order: "po-card",
      inventory_dashboard: "inventory-dashboard",
      view_po_draft: "records-table",
    };
    for (const [tool, widget] of Object.entries(links)) expect(tools.find((t: { name: string }) => t.name === tool)._meta?.ui?.resourceUri, tool).toBe(`ui://stockroom/${widget}.html`);
    for (const widget of new Set(Object.values(links))) {
      const uri = `ui://stockroom/${widget}.html`;
      const { contents } = (await rpc("resources/read", { uri }, uri)).result;
      expect(contents[0].mimeType).toBe("text/html;profile=mcp-app");
      expect(contents[0].text).toContain(`data-widget="${widget}"`);
      expect(contents[0].text).not.toContain("Olive Oil");
    }
  });
});
