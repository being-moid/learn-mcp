import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { runPurchaseOrder, type PurchaseOrderParams } from "../../application/services/purchase-order-job";
import { parseTenantEnvelope } from "../../domain/tenant";
import { selectPurchaseOrderDependencies } from "../../composition";

// The Cloudflare Workflow behind each purchase order (step 21, extra 2). It's
// part of this Worker (bound as PURCHASE_ORDER in wrangler.jsonc), so the
// tools start it and tell it about decisions. The steps live in
// purchase-order-job.ts; this class hands them Cloudflare's durable `step`
// and re-reads the tenant envelope from the params, never trusting it as is.
export class PurchaseOrderWorkflow extends WorkflowEntrypoint<Env, PurchaseOrderParams> {
  async run(event: WorkflowEvent<PurchaseOrderParams>, step: WorkflowStep): Promise<string> {
    const envelope = parseTenantEnvelope(event.payload.envelope);
    const poNumber = String(event.payload.poNumber);
    if (!/^PO-\d{4,}$/.test(poNumber)) throw new Error("Not a purchase order number.");
    return runPurchaseOrder(
      { envelope, poNumber },
      {
        do: (name, run) => step.do(name, run as never) as never,
        waitForEvent: (name, options) => step.waitForEvent(name, options as never) as never,
      },
      selectPurchaseOrderDependencies(),
    );
  }
}
