import { describe, expect, it } from "vitest";
import { callConfirmed, callTool, rpc } from "../../helpers/mcp";
import { addMember, createAccount, issueAccessToken, registerClient } from "../../helpers/oauth";

// The order tools' contracts, with the database replaced by a fixed stand-in
// (DATABASE_FOR_TESTS in vitest.config.ts) holding five orders. The SQL, the
// transaction and row-level security are tested against a real Neon branch
// by `npm run test:db` (test-db/sales-repository.db.ts, test-db/data-matrix.db.ts).

describe("order tools", () => {
  it("are listed with the right hints, and take no SQL, table or company", async () => {
    const { tools } = (await rpc("tools/list", {})).result;
    const byName = (name: string) => tools.find((t: { name: string }) => t.name === name);
    expect(byName("list_orders").annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(byName("get_sales_summary").annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    // Adds a row: not read-only; changes nothing existing: not destructive;
    // a repeat records a second order: not idempotent.
    expect(byName("create_order").annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    for (const name of ["list_orders", "get_sales_summary", "create_order"]) {
      const inputs = Object.keys(byName(name).inputSchema.properties ?? {});
      expect(inputs.filter((k) => /sql|query|table|org|company/i.test(k)), name).toEqual([]);
    }
  });

  it("list_orders pages with an opaque cursor until the last page", async () => {
    const first = await callTool("list_orders", { limit: 2 });
    expect(first.structuredContent.orders.map((o: { orderNumber: string }) => o.orderNumber)).toEqual(["SO-0005", "SO-0004"]);
    expect(first.structuredContent.orders[0]).not.toHaveProperty("orderId"); // internal IDs stay internal
    expect(first.content[0].text).toContain("more available");
    const second = await callTool("list_orders", { limit: 2, cursor: first.structuredContent.nextCursor });
    expect(second.structuredContent.orders.map((o: { orderNumber: string }) => o.orderNumber)).toEqual(["SO-0003", "SO-0002"]);
    const last = await callTool("list_orders", { limit: 2, cursor: second.structuredContent.nextCursor });
    expect(last.structuredContent.orders.map((o: { orderNumber: string }) => o.orderNumber)).toEqual(["SO-0001"]);
    expect(last.structuredContent.nextCursor).toBeUndefined();
  });

  it("list_orders refuses a cursor it didn't make, and backwards dates", async () => {
    const forged = await callTool("list_orders", { cursor: "not-a-cursor" });
    expect(forged.isError).toBe(true);
    expect(forged.content[0].text).toContain("Start again without a cursor");
    const backwards = await callTool("list_orders", { from: "2026-11-30", to: "2026-01-01" });
    expect(backwards.content[0].text).toContain("Swap them");
    expect((await callTool("list_orders", { limit: 500 })).isError).toBe(true);
  });

  it("get_sales_summary returns rows and the grand total", async () => {
    const result = await callTool("get_sales_summary", { group_by: "month" });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.total).toEqual({ orders: 5, units: 21, revenue: 170.47 });
    expect(result.content[0].text).toContain("$170.47 in all");
    expect((await callTool("get_sales_summary", { group_by: "region" })).isError).toBe(true);
  });

  it("create_order records an order at list price and says what it charged", async () => {
    const result = await callTool("create_order", {
      customer: "Corner Market",
      lines: [{ product: "Olive Oil 1L", quantity: 2 }],
      order_date: "2026-11-01",
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ orderNumber: "SO-0006", customer: "Corner Market", total: 25.98 });
    expect(result.content[0].text).toContain("2 x Olive Oil 1L at $12.99 = $25.98");
  });

  it("create_order refuses bad orders with errors the model can act on", async () => {
    const future = await callTool("create_order", { customer: "Corner Market", lines: [{ product: "Olive Oil 1L", quantity: 1 }], order_date: "2999-01-01" });
    expect(future.content[0].text).toContain("is in the future");
    const twice = await callTool("create_order", {
      customer: "Corner Market",
      lines: [{ product: "Olive Oil 1L", quantity: 1 }, { product: "olive oil 1l", quantity: 2 }],
    });
    expect(twice.content[0].text).toContain("is on the order twice");
    const unknown = await callTool("create_order", { customer: "Nobody Ltd", lines: [{ product: "Olive Oil 1L", quantity: 1 }] });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0].text).toContain('No customer named "Nobody Ltd"');
    for (const lines of [[], [{ product: "Olive Oil 1L", quantity: 0 }], [{ product: "Olive Oil 1L", quantity: 1.5 }]]) {
      expect((await callTool("create_order", { customer: "Corner Market", lines })).isError, JSON.stringify(lines)).toBe(true);
    }
  });

  it("create_order needs sales:write, and the read tools need sales:read", async () => {
    const owner = await createAccount("OrdersOwner");
    const client = await registerClient();
    const ownerToken = await issueAccessToken(owner, client);
    const member = await addMember(owner, "ReadOnly");
    const memberToken = await issueAccessToken(member, client, owner.organizationId);
    const role = await callTool("create_role", { name: "Viewer", permissions: ["sales:read"] }, ownerToken);
    await callConfirmed("assign_member_role", { email: member.email, roleId: role.structuredContent.id }, ownerToken);

    const refused = await callTool("create_order", { customer: "Corner Market", lines: [{ product: "Olive Oil 1L", quantity: 1 }] }, memberToken);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain('"sales:write" permission');
    expect((await callTool("list_orders", {}, memberToken)).isError).toBeFalsy();
  });
});
