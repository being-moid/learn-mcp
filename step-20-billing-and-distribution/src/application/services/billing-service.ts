import { billingPeriod, effectivePlanId, limitMessage, PlanLimitError, UNMETERED_TOOLS, type CompanyPlan, type Meter, type Plan, type PlanId } from "../../domain/billing";
import { GuardrailError } from "../../domain/errors";
import type { BillingRepository, PaymentProvider, UsageMeter } from "../../domain/ports/billing/billing";
import type { ConfirmationSealer } from "../../domain/confirmations";
import type { TenantContext } from "../../domain/tenant";
import type { CachedPlan } from "../../infrastructure/cache/kv-plan-cache";

// Billing for the signed-in company (step 20): which plan applies, counting
// usage against it on every call, and starting an upgrade on Stripe's page.

export interface PlanCache {
  get(orgId: string): Promise<CachedPlan | null>;
  put(orgId: string, value: CachedPlan): Promise<void>;
}

export interface BillingDependencies {
  repository: BillingRepository;
  meter: UsageMeter;
  payments: PaymentProvider;
  cache: PlanCache;
  /** This server's public address, for the upgrade page and Checkout's return links. */
  publicUrl: string;
  /** Seals upgrade links (step 16's HMAC sealer), bound to the company, the person and the plan. */
  links?: ConfirmationSealer;
}

/** How long an upgrade link works: long enough to open it, short enough that a forwarded one goes stale. */
export const UPGRADE_LINK_TTL_MS = 30 * 60 * 1000;
export const UPGRADE_LINK_ACTION = "billing_checkout";

export interface MyPlan {
  plan: { id: PlanId; name: string; priceUsdMonthly: number };
  status: CompanyPlan["status"];
  renewsOn: string | null;
  period: string;
  usage: Array<{ meter: Meter; label: string; used: number; limit: number }>;
  plans: Array<{ id: PlanId; name: string; priceUsdMonthly: number; limits: Plan["limits"]; upgradeUrl: string | null }>;
  canManage: boolean;
  billingConfigured: boolean;
}

const LABELS: Record<Meter, string> = { tool_calls: "Tool calls", reports: "Sales reports", import_rows: "Imported rows" };

/** Owners and Admins manage billing; a Member (or a custom role) can't. */
export function canManageBilling(tenant: Pick<TenantContext, "membership">): boolean {
  return tenant.membership.role.builtin === "owner" || tenant.membership.role.builtin === "admin";
}

/** A company's plan record, the plan list and the plan that applies, with no request behind it (queue consumers, the Workflow). */
export async function currentPlanOf(orgId: string, deps: Pick<BillingDependencies, "repository" | "cache">): Promise<CachedPlan & { plan: Plan }> {
  let cached = await deps.cache.get(orgId);
  if (!cached) {
    const [companyPlan, plans] = await Promise.all([deps.repository.companyPlan(), deps.repository.plans()]);
    cached = { companyPlan, plans };
    await deps.cache.put(orgId, cached);
  }
  const id = effectivePlanId(cached.companyPlan);
  return { ...cached, plan: cached.plans.find((p) => p.id === id) ?? cached.plans[0]! };
}

/**
 * The run-time plan check for background work (step 20): counts `amount`
 * against the company's plan as it is NOW, so work queued before a
 * cancellation stops at its next check instead of finishing on a plan the
 * company no longer has.
 */
export async function companyMayUse(orgId: string, meter: Meter, amount: number, deps: Pick<BillingDependencies, "repository" | "cache" | "meter">): Promise<{ allowed: true } | { allowed: false; reason: string }> {
  const { plan } = await currentPlanOf(orgId, deps);
  const decision = await deps.meter.take(meter, amount, plan.limits[meter], billingPeriod());
  if (decision.allowed) return { allowed: true };
  return { allowed: false, reason: `The company's ${plan.name} plan has no ${meter.replace("_", " ")} left this month (${decision.used} of ${decision.limit} used), so the rest wasn't done.` };
}

/** Whether the company's reports this month are still within its current plan (checked before a report is published). */
export async function reportsWithinPlan(orgId: string, deps: Pick<BillingDependencies, "repository" | "cache" | "meter">): Promise<{ allowed: true } | { allowed: false; reason: string }> {
  const { plan } = await currentPlanOf(orgId, deps);
  const used = (await deps.meter.usage(billingPeriod())).reports;
  if (used <= plan.limits.reports) return { allowed: true };
  return { allowed: false, reason: `The company's plan changed to ${plan.name}, which includes ${plan.limits.reports} reports a month (${used} started), so this report wasn't published.` };
}

export class BillingService {
  constructor(
    private readonly deps: BillingDependencies,
    private readonly tenant: TenantContext,
  ) {}

  /** The company's plan record and the plan list (cached for a minute). */
  current(): Promise<CachedPlan & { plan: Plan }> {
    return currentPlanOf(this.tenant.orgId, this.deps);
  }

  /**
   * A link that opens Stripe Checkout for `planId` in the browser, outside
   * the chat: /billing/checkout with a sealed token bound to this company,
   * this person and the plan, for 30 minutes. Only for an Owner or Admin;
   * anyone else gets null (they ask one of them).
   */
  async upgradeUrl(planId: PlanId): Promise<string | null> {
    if (!canManageBilling(this.tenant) || !this.deps.links || planId === "free") return null;
    const token = await this.deps.links.seal({ o: this.tenant.orgId, u: this.tenant.userId, t: UPGRADE_LINK_ACTION, h: planId, p: "", e: Date.now() + UPGRADE_LINK_TTL_MS });
    return `${this.deps.publicUrl}/billing/checkout?t=${encodeURIComponent(token)}`;
  }

  /**
   * Counts `amount` of `meter` against the company's plan, or throws
   * PlanLimitError (with an upgrade link) and counts nothing.
   */
  async charge(meter: Meter, amount = 1): Promise<void> {
    const { plan } = await this.current();
    const decision = await this.deps.meter.take(meter, amount, plan.limits[meter], billingPeriod());
    if (!decision.allowed) throw new PlanLimitError(meter, limitMessage(meter, plan, await this.upgradeUrl(plan.id === "free" ? "pro" : "team")));
  }

  /** The plan check at the start of every tool call (the tool kit calls it). */
  async checkToolCall(tool: string): Promise<void> {
    if (UNMETERED_TOOLS.has(tool)) return;
    await this.charge("tool_calls");
  }

  /** How many reports are left this month, and of how many: for the cost confirmation before a report. */
  async reportsLeft(): Promise<{ left: number; limit: number; planName: string }> {
    const { plan } = await this.current();
    const used = (await this.deps.meter.usage(billingPeriod())).reports;
    return { left: Math.max(plan.limits.reports - used, 0), limit: plan.limits.reports, planName: plan.name };
  }

  async myPlan(): Promise<MyPlan> {
    const { plan, plans, companyPlan } = await this.current();
    const period = billingPeriod();
    const used = await this.deps.meter.usage(period);
    const dollars = (p: Plan) => p.priceUsdCents / 100;
    return {
      plan: { id: plan.id, name: plan.name, priceUsdMonthly: dollars(plan) },
      status: companyPlan.status,
      renewsOn: companyPlan.status === "canceled" ? null : companyPlan.currentPeriodEnd,
      period,
      usage: (Object.keys(LABELS) as Meter[]).map((m) => ({ meter: m, label: LABELS[m], used: used[m], limit: plan.limits[m] })),
      plans: await Promise.all(plans.map(async (p) => ({ id: p.id, name: p.name, priceUsdMonthly: dollars(p), limits: p.limits, upgradeUrl: p.id !== plan.id ? await this.upgradeUrl(p.id) : null }))),
      canManage: canManageBilling(this.tenant),
      billingConfigured: this.deps.payments.configured,
    };
  }

  /**
   * Creates a Stripe Checkout session for this company and records it, so
   * the webhook finds the company from the session, never from anything the
   * client or Stripe's metadata says. Owners and Admins only. The plan
   * changes only when Stripe's webhook says the payment went through.
   */
  async startCheckout(planId: PlanId): Promise<{ sessionId: string; url: string; plan: Plan }> {
    if (!canManageBilling(this.tenant)) throw new GuardrailError("Only an Owner or Admin of the company can change its plan. Ask one of them to upgrade.");
    if (planId === "free") throw new GuardrailError("Free needs no checkout. To leave a paid plan, cancel it from the Stripe receipt or ask Stockroom support.");
    const { plan: currentPlan, plans } = await this.current();
    const target = plans.find((p) => p.id === planId)!;
    if (currentPlan.id === planId) throw new GuardrailError(`Your company is already on ${target.name}.`);
    if (!this.deps.payments.configured || !target.stripePriceId) {
      throw new GuardrailError("Billing isn't set up on this server yet (no Stripe keys or prices), so plans can't be changed right now.");
    }
    const session = await this.deps.payments.createCheckoutSession({
      priceId: target.stripePriceId,
      successUrl: `${this.deps.publicUrl}/billing/done?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${this.deps.publicUrl}/billing/cancelled`,
      orgId: this.tenant.orgId,
      planId,
    });
    await this.deps.repository.recordCheckout(session.id, this.tenant.userId, planId);
    return { sessionId: session.id, url: session.url, plan: target };
  }
}
