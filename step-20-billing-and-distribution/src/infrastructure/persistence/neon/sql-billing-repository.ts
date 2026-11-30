import { FREE, isPlanId, type CompanyPlan, type Plan, type PlanId } from "../../../domain/billing";
import type { ApplyOutcome, BillingRepository, BillingWebhookStore, CheckoutCompleted, SubscriptionChanged } from "../../../domain/ports/billing/billing";
import { inSpan } from "../../observability/telemetry";
import { withClient, type HyperdriveBinding } from "./postgres-client";
import type { TenantDatabase } from "./tenant-database";

// Billing in Neon (migration 0016), always in the shared database: billing is
// Stockroom's own record of its customers, whatever their tier.

function toPlan(r: Record<string, unknown>): Plan {
  return {
    id: r.plan_id as PlanId,
    name: String(r.name),
    priceUsdCents: Number(r.price_usd_cents),
    limits: { tool_calls: Number(r.tool_calls_per_month), reports: Number(r.reports_per_month), import_rows: Number(r.import_rows_per_month) },
    stripePriceId: r.stripe_price_id === null ? null : String(r.stripe_price_id),
  };
}

/** The tools' side, as stockroom_app under row-level security: read plans and its own plan, record its own Checkout sessions. */
export class SqlBillingRepository implements BillingRepository {
  constructor(
    private readonly db: TenantDatabase,
    private readonly organizationId: string,
  ) {}

  plans(): Promise<Plan[]> {
    return this.db.forTenant(this.organizationId, async (query) => (await query(`SELECT * FROM plans ORDER BY sort`, [])).map(toPlan));
  }

  companyPlan(): Promise<CompanyPlan> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const [r] = await query(`SELECT plan_id, status, current_period_end FROM company_plans WHERE org_id = $1`, [this.organizationId]);
      if (!r || !isPlanId(r.plan_id)) return FREE;
      return { planId: r.plan_id, status: r.status as CompanyPlan["status"], currentPeriodEnd: r.current_period_end ? new Date(r.current_period_end as string).toISOString() : null };
    });
  }

  recordCheckout(sessionId: string, userId: string, planId: PlanId): Promise<void> {
    return this.db.forTenant(this.organizationId, async (query) => {
      await query(`INSERT INTO checkout_sessions (session_id, org_id, user_id, plan_id) VALUES ($1, $2, $3, $4)`, [sessionId, this.organizationId, userId, planId]);
    });
  }
}

function toOutcome(r: Record<string, unknown> | undefined): ApplyOutcome {
  const kind = String(r?.out_outcome);
  if (kind === "applied") return { kind, orgId: String(r!.out_org_id), planId: r!.out_plan_id as PlanId };
  if (kind === "stale") return { kind, orgId: String(r!.out_org_id) };
  if (kind === "duplicate" || kind === "unknown_session" || kind === "unknown_subscription") return { kind };
  throw new Error(`unexpected billing outcome ${kind}`);
}

/**
 * The Stripe webhook's side, as stockroom_projector (no person behind it):
 * it may only call the two functions, which do the finding, the once-only
 * check and the ordering check in one transaction.
 */
export class SqlBillingWebhookStore implements BillingWebhookStore {
  constructor(private readonly hyperdrive: HyperdriveBinding) {}

  private call(fn: string, params: unknown[]): Promise<ApplyOutcome> {
    return inSpan(`neon ${fn}`, { "db.system": "postgresql", "db.role": "stockroom_projector" }, () =>
      withClient(this.hyperdrive, async (client) => {
        const placeholders = params.map((_, i) => `$${i + 1}`).join(", ");
        const { rows } = await client.query(`SELECT * FROM ${fn}(${placeholders})`, params);
        return toOutcome(rows[0]);
      }),
    );
  }

  applyCheckoutCompleted(e: CheckoutCompleted): Promise<ApplyOutcome> {
    return this.call("billing_apply_checkout", [e.eventId, e.created, e.sessionId, e.customerId, e.subscriptionId, e.periodEnd]);
  }

  applySubscriptionChanged(e: SubscriptionChanged): Promise<ApplyOutcome> {
    return this.call("billing_apply_subscription", [e.eventId, e.created, e.type, e.subscriptionId, e.status, e.priceId, e.periodEnd]);
  }
}
