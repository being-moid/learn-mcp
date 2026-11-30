import { can } from "../../domain/entities/membership";
import type { InventoryRepository } from "../../domain/ports/persistence/inventory-repository";
import type { MembershipReader } from "../../domain/ports/persistence/membership-reader";
import type { TenantEnvelope } from "../../domain/tenant";

// The purchase-order job (step 21's second extra, as step 13 taught): one
// Workflow run per order, from submission to delivery.
//
//   1. wait for a manager's decision, reminding the creator each day it
//      waits; after three days unapproved, cancel it;
//   2. once approved, re-check that the approver is STILL allowed to approve,
//      right before acting, then mark it sent to the supplier;
//   3. wait for the delivery until the supplier's lead time (plus two days)
//      has passed, then flag it overdue and keep waiting, reminding every
//      three days, up to three times.
//
// Decisions come from the tools (approve, reject, receive, cancel), which
// change the order themselves while the user is there, then tell the run with
// a "decision" event. The run only acts on its own (reminders, sending,
// auto-cancel) and re-checks before each of those. Everything is recorded in
// po_activity, which the PO card shows as the order's timeline.

export interface PurchaseOrderParams {
  envelope: TenantEnvelope;
  poNumber: string;
}

export type Decision = "approval" | "rejection" | "delivery" | "cancellation";

export interface PoStepRunner {
  do<T>(name: string, run: () => Promise<T>): Promise<T>;
  /** Resolves with the next "decision" event, or throws when the timeout passes first. */
  waitForEvent<T>(name: string, options: { type: string; timeout: string }): Promise<{ payload: T }>;
}

export interface PurchaseOrderDependencies {
  repositoryFor(organizationId: string): InventoryRepository;
  memberships: MembershipReader;
  /** Today's date (UTC, YYYY-MM-DD); a parameter so tests can move time. */
  today?: () => string;
}

export const APPROVAL_REMINDERS = 2; // waits a day, reminds, twice; cancels after the third day
export const DELIVERY_REMINDERS = 3;
const SYSTEM = "system";

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

async function nextDecision(step: PoStepRunner, name: string, timeout: string): Promise<Decision | "timeout"> {
  try {
    const { payload } = await step.waitForEvent<{ event: Decision }>(name, { type: "decision", timeout });
    return payload.event;
  } catch {
    return "timeout";
  }
}

export async function runPurchaseOrder(params: PurchaseOrderParams, step: PoStepRunner, deps: PurchaseOrderDependencies): Promise<string> {
  const { envelope, poNumber } = params;
  const repo = deps.repositoryFor(envelope.orgId);
  const today = deps.today ?? (() => new Date().toISOString().slice(0, 10));

  // 1. The manager's decision.
  let decision: Decision | "timeout" = "timeout";
  for (let day = 0; day <= APPROVAL_REMINDERS; day++) {
    decision = await nextDecision(step, `wait for approval (day ${day + 1})`, "1 day");
    if (decision !== "timeout") break;
    if (day < APPROVAL_REMINDERS) {
      await step.do(`approval reminder ${day + 1}`, () => repo.addActivity(poNumber, { event: "reminder", actor: SYSTEM, detail: `Still waiting for a manager's approval (day ${day + 1}).` }));
    }
  }
  if (decision === "timeout") {
    await step.do("cancel: not approved", () => repo.transition(poNumber, ["submitted"], "cancelled", { event: "cancelled", actor: SYSTEM, detail: "No manager approved it within 3 days." }));
    return "cancelled (not approved)";
  }
  if (decision !== "approval") return decision === "rejection" ? "rejected" : "cancelled";

  // 2. Send it, but only if the approver may still approve, checked now.
  const sent = await step.do("send to the supplier", async () => {
    const po = await repo.purchaseOrder(poNumber);
    if (!po || po.status !== "approved") return po?.status ?? "missing";
    const approver = po.approvedBy ? await deps.memberships.find(po.approvedBy, envelope.orgId) : null;
    if (!approver || !can(approver, "purchasing:approve")) {
      await repo.transition(poNumber, ["approved"], "cancelled", { event: "cancelled", actor: SYSTEM, detail: "The manager who approved it can no longer approve orders, so it wasn't sent. Ask a current manager to approve a new order." });
      return "cancelled";
    }
    await repo.transition(poNumber, ["approved"], "sent", { event: "sent", actor: SYSTEM, detail: po.supplierEmail ? `Sent to ${po.supplier} (${po.supplierEmail}).` : `Sent to ${po.supplier}.` });
    return "sent";
  });
  if (sent === "received") return "received";
  if (sent !== "sent") return sent;

  // 3. The delivery: first until the expected date (plus two days' grace), then every three days.
  const po = await step.do("read the expected date", async () => (await repo.purchaseOrder(poNumber))?.expectedDate ?? null);
  const firstWait = Math.max(daysBetween(today(), po ?? today()) + 2, 1);
  for (let round = 0; round <= DELIVERY_REMINDERS; round++) {
    const timeout = round === 0 ? `${firstWait} days` : "3 days";
    const d = await nextDecision(step, `wait for the delivery (${round + 1})`, timeout);
    if (d === "delivery") return "received";
    if (d === "cancellation") return "cancelled";
    if (d !== "timeout") continue;
    if (round < DELIVERY_REMINDERS) {
      await step.do(`overdue reminder ${round + 1}`, () => repo.addActivity(poNumber, { event: "overdue", actor: SYSTEM, detail: `The delivery is late (expected ${po ?? "by now"}). Check with the supplier, then receive it with receive_purchase_order.` }));
    }
  }
  return "overdue (still open)";
}
