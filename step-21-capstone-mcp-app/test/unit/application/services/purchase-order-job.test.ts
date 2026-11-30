import { describe, expect, it } from "vitest";
import { runPurchaseOrder, type Decision, type PoStepRunner } from "../../../../src/application/services/purchase-order-job";
import type { Membership } from "../../../../src/domain/entities/membership";
import { MemoryInventoryRepository } from "../../../../src/infrastructure/persistence/memory/memory-inventory-repository";
import { canTransition, expectedDate, nextActions, signedQuantity, suggestedQuantity } from "../../../../src/domain/inventory";

// The purchase-order job's steps with a scripted step runner: each wait gets
// the next scripted decision, or times out. This drives days of waiting
// (reminders, auto-cancel, overdue) in milliseconds.

function runner(script: Array<Decision | "timeout">): PoStepRunner & { names: string[] } {
  const names: string[] = [];
  return {
    names,
    do: async (name, run) => {
      names.push(name);
      return run();
    },
    waitForEvent: async (name) => {
      names.push(name);
      const next = script.shift() ?? "timeout";
      if (next === "timeout") throw new Error("timed out");
      return { payload: { event: next } as never };
    },
  };
}

const manager = (userId: string, orgId: string): Membership => ({ userId, organizationId: orgId, tenantId: null, role: { id: "r", name: "Manager", builtin: "admin" }, permissions: ["purchasing:approve"] });

async function setup(name: string, approverStillManager = true) {
  const orgId = `job-${name}-${crypto.randomUUID()}`;
  const repo = new MemoryInventoryRepository(orgId);
  const po = await repo.createPurchaseOrder({ supplierName: "Andalus Foods", lines: [{ sku: "OIL-1L", quantity: 48 }], userId: "staff", today: "2026-12-01" });
  const deps = {
    repositoryFor: () => repo,
    memberships: { find: async (userId: string) => (approverStillManager ? manager(userId, orgId) : null) } as never,
    today: () => "2026-12-01",
  };
  const params = { envelope: { orgId, userId: "staff", requestId: "r" }, poNumber: po.poNumber };
  return { repo, deps, params, poNumber: po.poNumber };
}

describe("purchase-order job", () => {
  it("reminds daily while waiting for approval, then cancels after three days", async () => {
    const s = await setup("unapproved");
    const step = runner(["timeout", "timeout", "timeout"]);
    expect(await runPurchaseOrder(s.params, step, s.deps)).toBe("cancelled (not approved)");
    const po = (await s.repo.purchaseOrder(s.poNumber))!;
    expect(po.status).toBe("cancelled");
    expect(po.activity.map((a) => a.event)).toEqual(["submitted", "reminder", "reminder", "cancelled"]);
  });

  it("after approval it re-checks the approver and sends; then waits for the delivery, flagging it overdue", async () => {
    const s = await setup("approved");
    await s.repo.transition(s.poNumber, ["submitted"], "approved", { event: "approved", actor: "mgr", detail: null }, "mgr");
    const step = runner(["approval", "timeout", "delivery"]);
    expect(await runPurchaseOrder(s.params, step, s.deps)).toBe("received");
    const po = (await s.repo.purchaseOrder(s.poNumber))!;
    expect(po.activity.map((a) => a.event)).toEqual(["submitted", "approved", "sent", "overdue"]);
    expect(step.names).toContain("wait for the delivery (1)");
  });

  it("an approver who lost the right before sending stops the order instead of sending it", async () => {
    const s = await setup("demoted", false);
    await s.repo.transition(s.poNumber, ["submitted"], "approved", { event: "approved", actor: "mgr", detail: null }, "mgr");
    expect(await runPurchaseOrder(s.params, runner(["approval"]), s.deps)).toBe("cancelled");
    const po = (await s.repo.purchaseOrder(s.poNumber))!;
    expect(po.status).toBe("cancelled");
    expect(po.activity.at(-1)?.detail).toContain("can no longer approve orders");
  });

  it("a rejection or cancellation ends the run without acting", async () => {
    const s = await setup("rejected");
    expect(await runPurchaseOrder(s.params, runner(["rejection"]), s.deps)).toBe("rejected");
    expect(await runPurchaseOrder((await setup("cancelled")).params, runner(["cancellation"]), (await setup("x")).deps)).toBe("cancelled");
  });
});

describe("inventory rules", () => {
  it("suggests enough to get back above the reorder point", () => {
    expect(suggestedQuantity({ onHand: 12, reorderPoint: 20, reorderQuantity: 48 })).toBe(48);
    expect(suggestedQuantity({ onHand: -5, reorderPoint: 100, reorderQuantity: 10 })).toBe(106);
  });

  it("signs movements, allows only valid status changes, and offers the right next actions", () => {
    expect(signedQuantity("sale", 3)).toBe(-3);
    expect(signedQuantity("receipt", -3)).toBe(3);
    expect(signedQuantity("adjustment", -3)).toBe(-3);
    expect(canTransition("receive", "sent")).toBe(true);
    expect(canTransition("receive", "submitted")).toBe(false);
    expect(canTransition("cancel", "received")).toBe(false);
    expect(nextActions("submitted", { approve: false, receive: true })).toEqual([]);
    expect(nextActions("sent", { approve: true, receive: true })).toEqual(["receive_purchase_order", "cancel_purchase_order"]);
    expect(expectedDate("2026-12-28", 5)).toBe("2027-01-02");
  });
});
