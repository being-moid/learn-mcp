import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@neondatabase/serverless";
import { connectToBranch } from "../db/lib/neon-branch.ts";
import { SqlInventoryRepository } from "../src/infrastructure/persistence/neon/sql-inventory-repository";
import { appDatabase, TEST_BRANCH } from "./app-database";

// Stockroom Inventory's SQL on a real branch (Neon project stockroom-inventory,
// branch dev), as stockroom_app under forced row-level security: what the
// Workers-runtime tests check against the in-memory stand-in, here for real.

const RUN = Date.now().toString(36);
const A = `inv-a-${RUN}`;
const B = `inv-b-${RUN}`;
let client: Client;
let a: SqlInventoryRepository;
let b: SqlInventoryRepository;

beforeAll(async () => {
  client = await connectToBranch(TEST_BRANCH);
  a = new SqlInventoryRepository(appDatabase(client), A);
  b = new SqlInventoryRepository(appDatabase(client), B);
  for (const repo of [a, b]) {
    await repo.addSupplier({ name: "Andalus Foods", email: "orders@andalus.example", leadTimeDays: 5, termsNote: null });
    await repo.addProduct({ sku: "OIL-1L", name: "Olive Oil 1L", unit: "bottle", unitCost: 6.5, reorderPoint: 20, reorderQuantity: 48, supplierName: "Andalus Foods" });
    await repo.recordMovement({ sku: "OIL-1L", kind: "count", quantity: 12, userId: "seed" });
  }
});

afterAll(async () => {
  if (!client) return;
  // As the owner (BYPASSRLS), only this run's rows; children first.
  for (const t of ["po_activity", "purchase_order_lines", "purchase_orders", "stock_movements", "products", "suppliers"]) await client.query(`DELETE FROM ${t} WHERE org_id IN ($1, $2)`, [A, B]);
  await client.end();
});

describe("inventory SQL under row-level security", () => {
  it("derives stock from movements, and flags low stock", async () => {
    const [oil] = await a.listStock({ limit: 10 });
    expect(oil).toMatchObject({ sku: "OIL-1L", onHand: 12, low: true, stockValue: 78, supplier: "Andalus Foods" });
    expect((await a.recordMovement({ sku: "OIL-1L", kind: "sale", quantity: 2, userId: "u" })).onHand).toBe(10);
    await expect(a.recordMovement({ sku: "OIL-1L", kind: "sale", quantity: 50, userId: "u" })).rejects.toThrow(/below zero/);
    expect((await b.product("OIL-1L"))!.onHand).toBe(12); // B's stock is B's
  });

  it("numbers orders per company, moves status once, and receives into stock once", async () => {
    const po = await a.createPurchaseOrder({ supplierName: "Andalus Foods", lines: [{ sku: "OIL-1L", quantity: 48 }], userId: "staff", today: "2026-12-01" });
    expect(po).toMatchObject({ poNumber: "PO-1001", status: "submitted", total: 312, expectedDate: "2026-12-06" });
    expect((await b.createPurchaseOrder({ supplierName: "Andalus Foods", lines: [{ sku: "OIL-1L", quantity: 1 }], userId: "staff", today: "2026-12-01" })).poNumber).toBe("PO-1001");
    expect(await a.transition("PO-1001", ["submitted"], "approved", { event: "approved", actor: "mgr", detail: null }, "mgr")).toMatchObject({ status: "approved", approvedBy: "mgr" });
    expect(await a.transition("PO-1001", ["submitted"], "approved", { event: "approved", actor: "mgr2", detail: null }, "mgr2")).toBeNull();
    expect((await a.receive("PO-1001", ["approved", "sent"], "staff"))!.status).toBe("received");
    expect(await a.receive("PO-1001", ["approved", "sent"], "staff")).toBeNull();
    expect((await a.product("OIL-1L"))!.onHand).toBe(58);
    expect((await b.purchaseOrder("PO-1001"))!.lines[0]!.quantity).toBe(1); // B's PO-1001 is B's own
  });

  it("the dashboard counts only the caller's company", async () => {
    const d = await b.dashboard("2026-12-01");
    expect(d).toMatchObject({ products: 1, lowCount: 1, awaitingApproval: 1 });
  });

  it("refuses another company's rows on write, and history can't be changed or deleted", async () => {
    const db = appDatabase(client);
    await expect(db.forTenant(A, (q) => q("INSERT INTO suppliers (org_id, name) VALUES ($1, 'Smuggled')", [B]))).rejects.toThrow(/row-level security/);
    await expect(db.forTenant(A, (q) => q("UPDATE stock_movements SET quantity = 1000 WHERE org_id = $1", [A]))).rejects.toThrow(/permission denied/);
    await expect(db.forTenant(A, (q) => q("DELETE FROM purchase_orders WHERE org_id = $1", [A]))).rejects.toThrow(/permission denied/);
    // forTenant won't run without a company; and a transaction that sets none sees nothing at all.
    await expect(db.forTenant("", async () => 0)).rejects.toThrow(/needs a company/);
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE stockroom_app");
    const { rows } = await client.query("SELECT count(*)::int AS n FROM products");
    await client.query("COMMIT");
    expect(rows[0].n).toBe(0);
  });
});
