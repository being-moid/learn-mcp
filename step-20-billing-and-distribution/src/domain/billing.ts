// Plans, usage and the rules the server applies on every call (step 20).
//
// The server, never the model or a widget, decides whether a company's plan
// allows a call. Usage is counted per company per calendar month (UTC) in
// the company's own Durable Object (CompanyMeter, named org:<orgId>), so one
// company's usage never counts against another's, and concurrent calls are
// counted one at a time.
//
// What's metered, and why (BILLING.md has the costs behind the numbers):
//   tool_calls   every tool call: Worker, Durable Object and Neon time
//   reports      each sales report: a Workflow run reading a year of orders
//   import_rows  each imported row: a queue message share and Neon writes

export type PlanId = "free" | "pro" | "team";
export type Meter = "tool_calls" | "reports" | "import_rows";
export const METERS: readonly Meter[] = ["tool_calls", "reports", "import_rows"];

export interface Plan {
  id: PlanId;
  name: string;
  priceUsdCents: number;
  limits: Record<Meter, number>;
  /** The Stripe price for a paid plan, once db/stripe-setup.ts has created it. */
  stripePriceId: string | null;
}

/** The plans as migration 0016 seeds them in Neon (the in-memory stand-in uses these too). */
export const DEFAULT_PLANS: readonly Plan[] = [
  { id: "free", name: "Free", priceUsdCents: 0, limits: { tool_calls: 1000, reports: 3, import_rows: 1000 }, stripePriceId: null },
  { id: "pro", name: "Pro", priceUsdCents: 2900, limits: { tool_calls: 10000, reports: 20, import_rows: 20000 }, stripePriceId: null },
  { id: "team", name: "Team", priceUsdCents: 9900, limits: { tool_calls: 50000, reports: 100, import_rows: 100000 }, stripePriceId: null },
];

export function isPlanId(value: unknown): value is PlanId {
  return value === "free" || value === "pro" || value === "team";
}

export type PlanStatus = "active" | "past_due" | "canceled";

/** A company's plan as stored (company_plans); no row means Free. */
export interface CompanyPlan {
  planId: PlanId;
  status: PlanStatus;
  currentPeriodEnd: string | null;
}

export const FREE: CompanyPlan = { planId: "free", status: "active", currentPeriodEnd: null };

/** The plan whose limits apply: a cancelled subscription is Free; past due keeps its plan while Stripe retries. */
export function effectivePlanId(plan: CompanyPlan): PlanId {
  return plan.status === "canceled" ? "free" : plan.planId;
}

/** The usage period: the calendar month, UTC, "YYYY-MM". */
export function billingPeriod(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/** Tools that never count and never stop at a limit, so a company over its limit can still see its plan and upgrade. */
export const UNMETERED_TOOLS: ReadonlySet<string> = new Set(["get_my_plan", "upgrade_plan"]);

/** What a reached limit says: what happened, that nothing was done, and how to get more. */
export function limitMessage(meter: Meter, plan: Plan, upgradeUrl: string | null): string {
  const what = { tool_calls: `${plan.limits.tool_calls.toLocaleString("en-US")} tool calls`, reports: `${plan.limits.reports} sales reports`, import_rows: `${plan.limits.import_rows.toLocaleString("en-US")} imported rows` }[meter];
  return (
    `Your company's ${plan.name} plan includes ${what} a month, and this month's are used up, so nothing was done. ` +
    `It resets on the 1st. ` +
    (upgradeUrl
      ? `To get more, upgrade with upgrade_plan, or open ${upgradeUrl} (Stripe's checkout, in the browser; the link works for 30 minutes). `
      : `Ask an Owner or Admin of your company to upgrade (upgrade_plan). `) +
    `get_my_plan shows the usage.`
  );
}

/** Thrown when a plan's monthly limit is reached: recoverable, and the message says how to get more. */
export class PlanLimitError extends Error {
  constructor(
    readonly meter: Meter,
    message: string,
  ) {
    super(message);
    this.name = "PlanLimitError";
  }
}
