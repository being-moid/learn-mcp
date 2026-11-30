import type { CompanyPlan, Meter, Plan, PlanId } from "../../billing";

// The ports billing needs (step 20). Implementations: Neon (SQL) and the
// in-memory stand-in for tests; Stripe's REST API and a fake for tests; the
// CompanyMeter Durable Object.

/** One company's billing records, under row-level security (built for that company only). */
export interface BillingRepository {
  plans(): Promise<Plan[]>;
  /** The company's plan; Free when it has none. */
  companyPlan(): Promise<CompanyPlan>;
  /** Records a Checkout session the server created for this company, so the webhook can find the company from it. */
  recordCheckout(sessionId: string, userId: string, planId: PlanId): Promise<void>;
}

/** What a webhook event did. */
export type ApplyOutcome =
  | { kind: "applied"; orgId: string; planId: PlanId }
  | { kind: "duplicate" }
  | { kind: "stale"; orgId: string }
  | { kind: "unknown_session" }
  | { kind: "unknown_subscription" };

export interface CheckoutCompleted {
  eventId: string;
  /** Stripe's event.created, Unix seconds. */
  created: number;
  sessionId: string;
  customerId: string | null;
  subscriptionId: string | null;
  periodEnd: string | null;
}

export interface SubscriptionChanged {
  eventId: string;
  created: number;
  type: "customer.subscription.updated" | "customer.subscription.deleted";
  subscriptionId: string;
  status: string;
  priceId: string | null;
  periodEnd: string | null;
}

/**
 * The webhook's only way to change a plan (Neon: two SECURITY DEFINER
 * functions the service role may execute). Each finds the company from what
 * the server stored, processes an event once, and ignores an older one.
 */
export interface BillingWebhookStore {
  applyCheckoutCompleted(e: CheckoutCompleted): Promise<ApplyOutcome>;
  applySubscriptionChanged(e: SubscriptionChanged): Promise<ApplyOutcome>;
}

/** Stripe, as the server uses it: only creating Checkout sessions. */
export interface PaymentProvider {
  /** False until the Stripe secret key is set: upgrades then say billing isn't set up. */
  readonly configured: boolean;
  createCheckoutSession(input: { priceId: string; successUrl: string; cancelUrl: string; orgId: string; planId: PlanId }): Promise<{ id: string; url: string }>;
}

export interface MeterDecision {
  allowed: boolean;
  used: number;
  limit: number;
}

/** The company's usage counters for one period (CompanyMeter). */
export interface UsageMeter {
  /** Counts `amount` if it fits under `limit`, or refuses and counts nothing. One at a time per company. */
  take(meter: Meter, amount: number, limit: number, period: string): Promise<MeterDecision>;
  usage(period: string): Promise<Record<Meter, number>>;
}
