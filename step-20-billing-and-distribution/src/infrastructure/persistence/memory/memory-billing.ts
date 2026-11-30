import { DEFAULT_PLANS, FREE, type CompanyPlan, type Plan, type PlanId } from "../../../domain/billing";
import type { ApplyOutcome, BillingRepository, BillingWebhookStore, CheckoutCompleted, SubscriptionChanged } from "../../../domain/ports/billing/billing";

// Stands in for migration 0016's tables and functions in the Workers-runtime
// tests (DATABASE_FOR_TESTS=memory), with the same rules: the company comes
// from the stored Checkout session or subscription, each event applies once,
// and an older event never undoes a newer one. Test-only.

interface Stored extends CompanyPlan {
  customerId: string | null;
  subscriptionId: string | null;
  lastEventCreated: number;
}
const companies = new Map<string, Stored>();
const sessions = new Map<string, { orgId: string; userId: string; planId: PlanId }>();
const events = new Set<string>();
/** Price IDs for the paid plans in tests (db/stripe-setup.ts sets the real ones in Neon). */
export const TEST_PRICES: Record<"pro" | "team", string> = { pro: "price_test_pro", team: "price_test_team" };
const plans: Plan[] = DEFAULT_PLANS.map((p) => ({ ...p, stripePriceId: p.id === "free" ? null : TEST_PRICES[p.id] }));

export class MemoryBillingRepository implements BillingRepository {
  constructor(private readonly organizationId: string) {}

  async plans(): Promise<Plan[]> {
    return plans.map((p) => ({ ...p, limits: { ...p.limits } }));
  }

  async companyPlan(): Promise<CompanyPlan> {
    const c = companies.get(this.organizationId);
    return c ? { planId: c.planId, status: c.status, currentPeriodEnd: c.currentPeriodEnd } : FREE;
  }

  async recordCheckout(sessionId: string, userId: string, planId: PlanId): Promise<void> {
    if (sessions.has(sessionId)) throw new Error("duplicate session");
    sessions.set(sessionId, { orgId: this.organizationId, userId, planId });
  }
}

export class MemoryBillingWebhookStore implements BillingWebhookStore {
  async applyCheckoutCompleted(e: CheckoutCompleted): Promise<ApplyOutcome> {
    if (events.has(e.eventId)) return { kind: "duplicate" };
    events.add(e.eventId);
    const session = sessions.get(e.sessionId);
    if (!session) return { kind: "unknown_session" };
    const current = companies.get(session.orgId) ?? { ...FREE, customerId: null, subscriptionId: null, lastEventCreated: 0 };
    if (e.created < current.lastEventCreated) return { kind: "stale", orgId: session.orgId };
    companies.set(session.orgId, { planId: session.planId, status: "active", currentPeriodEnd: e.periodEnd, customerId: e.customerId, subscriptionId: e.subscriptionId, lastEventCreated: e.created });
    return { kind: "applied", orgId: session.orgId, planId: session.planId };
  }

  async applySubscriptionChanged(e: SubscriptionChanged): Promise<ApplyOutcome> {
    if (events.has(e.eventId)) return { kind: "duplicate" };
    events.add(e.eventId);
    const entry = [...companies.entries()].find(([, c]) => c.subscriptionId === e.subscriptionId);
    if (!entry) return { kind: "unknown_subscription" };
    const [orgId, current] = entry;
    if (e.created < current.lastEventCreated) return { kind: "stale", orgId };
    const cancelled = e.type === "customer.subscription.deleted" || ["canceled", "unpaid", "incomplete_expired"].includes(e.status);
    const planId: PlanId = cancelled ? "free" : (plans.find((p) => p.stripePriceId === e.priceId)?.id ?? current.planId);
    companies.set(orgId, { ...current, planId, status: cancelled ? "canceled" : e.status === "past_due" ? "past_due" : "active", currentPeriodEnd: e.periodEnd, lastEventCreated: e.created });
    return { kind: "applied", orgId, planId };
  }
}
