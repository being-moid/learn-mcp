import type { ApplyOutcome, BillingWebhookStore } from "../../domain/ports/billing/billing";
import { verifyStripeSignature } from "../../domain/stripe-signature";

// The Stripe webhook (step 20): POST /stripe/webhook. Stripe tells the server
// when a Checkout payment succeeds or a subscription changes or ends.
//
//   1. The signature is checked first (the endpoint's whsec_ secret), and the
//      body isn't trusted before it passes.
//   2. Only the event's IDs, timestamp, status and price are used. The company
//      is found by the store from the Checkout session (or subscription) the
//      server recorded for it, never from metadata or client_reference_id.
//   3. The store applies each event once and ignores one older than the change
//      already applied, in one transaction.
//   4. The company's cached plan is cleared, so the next tool call sees it.
//
// Every outcome answers 200 except a bad signature (400) and a failure (500,
// so Stripe retries). Other event types are acknowledged and ignored.

export interface BillingWebhookDependencies {
  store: BillingWebhookStore;
  /** The endpoint's signing secret; undefined until db/stripe-setup.ts has created the endpoint. */
  secret: string | undefined;
  clearPlanCache(orgId: string): Promise<void>;
  log?: (entry: Record<string, string | number | null>) => void;
}

interface StripeEvent {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
}

const EVENT_ID = /^evt_[A-Za-z0-9_]{6,200}$/;
const iso = (seconds: unknown) => (typeof seconds === "number" ? new Date(seconds * 1000).toISOString() : null);
const str = (v: unknown) => (typeof v === "string" ? v : v && typeof v === "object" && "id" in v && typeof v.id === "string" ? v.id : null);

export class BillingWebhookService {
  constructor(private readonly deps: BillingWebhookDependencies) {}

  async handle(rawBody: string, signature: string | null): Promise<{ status: number; body: string }> {
    if (!this.deps.secret) return { status: 503, body: "Webhook not configured" };
    const check = await verifyStripeSignature(rawBody, signature, this.deps.secret);
    if (!check.ok) {
      this.deps.log?.({ stripeWebhook: "rejected", reason: check.reason });
      return { status: 400, body: "Invalid signature" };
    }
    let event: StripeEvent;
    try {
      event = JSON.parse(rawBody) as StripeEvent;
      if (!EVENT_ID.test(event.id) || typeof event.created !== "number" || !event.data?.object) throw new Error("shape");
    } catch {
      return { status: 400, body: "Not a Stripe event" };
    }

    const outcome = await this.apply(event);
    if (outcome && (outcome.kind === "applied" || outcome.kind === "stale")) await this.deps.clearPlanCache(outcome.orgId);
    this.deps.log?.({ stripeWebhook: outcome?.kind ?? "ignored", type: event.type, eventId: event.id, org: outcome && "orgId" in outcome ? outcome.orgId : null });
    return { status: 200, body: outcome?.kind ?? "ignored" };
  }

  private async apply(event: StripeEvent): Promise<ApplyOutcome | null> {
    const o = event.data.object;
    if (event.type === "checkout.session.completed") {
      const sessionId = str(o.id);
      if (!sessionId || o.payment_status === "unpaid") return null; // nothing paid yet: wait for the next event
      return this.deps.store.applyCheckoutCompleted({
        eventId: event.id,
        created: event.created,
        sessionId,
        customerId: str(o.customer),
        subscriptionId: str(o.subscription),
        // The renewal date arrives with the subscription's own events.
        periodEnd: null,
      });
    }
    if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
      const subscriptionId = str(o.id);
      if (!subscriptionId) return null;
      const items = (o.items as { data?: Array<{ price?: { id?: string }; current_period_end?: number }> } | undefined)?.data ?? [];
      return this.deps.store.applySubscriptionChanged({
        eventId: event.id,
        created: event.created,
        type: event.type,
        subscriptionId,
        status: typeof o.status === "string" ? o.status : "active",
        priceId: items[0]?.price?.id ?? null,
        periodEnd: iso(items[0]?.current_period_end ?? o.current_period_end),
      });
    }
    return null;
  }
}
