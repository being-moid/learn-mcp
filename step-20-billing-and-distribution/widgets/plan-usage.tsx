import { useState } from "react";
import { DataTable, Section } from "./lib";
import { Status, useTool } from "./shared";

// PlanUsage (step 20): get_my_plan's result. The plan, this month's usage as
// bars against each limit, and the plans to compare. There's no checkout in
// here: an Owner or Admin gets an "Upgrade" button that asks the host to open
// the upgrade link in the browser (app.openLink, standard MCP Apps), where
// Stripe's own page takes the payment.

interface MyPlan {
  plan: { id: string; name: string; priceUsdMonthly: number };
  status: string;
  renewsOn: string | null;
  period: string;
  usage: Array<{ meter: string; label: string; used: number; limit: number }>;
  plans: Array<{ id: string; name: string; priceUsdMonthly: number; limits: Record<string, number>; upgradeUrl: string | null }>;
  canManage: boolean;
  billingConfigured: boolean;
}

const price = (n: number) => (n ? `$${n}/month` : "Free");

function PlanUsage() {
  const { app, data, error } = useTool<MyPlan>("PlanUsage");
  const [opening, setOpening] = useState<string | null>(null);
  if (!data) return <Status error={error} waiting="Loading your plan…" />;

  async function open(url: string, planId: string) {
    if (!app) return;
    setOpening(planId);
    try {
      await app.openLink({ url });
    } finally {
      setOpening(null);
    }
  }

  return (
    <div>
      <h2>
        {data.plan.name} plan · {price(data.plan.priceUsdMonthly)}
      </h2>
      <p className="muted">
        Usage for {data.period}
        {data.renewsOn ? ` · renews ${data.renewsOn.slice(0, 10)}` : ""}
        {data.status === "past_due" ? " · payment past due (Stripe is retrying)" : ""}
      </p>
      {data.usage.map((u) => {
        const share = Math.min(u.used / Math.max(u.limit, 1), 1);
        return (
          <div key={u.meter} className="meter">
            <div className="row" style={{ justifyContent: "space-between", margin: 0 }}>
              <span>{u.label}</span>
              <span className="muted">
                {u.used.toLocaleString("en-US")} of {u.limit.toLocaleString("en-US")}
              </span>
            </div>
            <svg width="100%" height="8" role="img" aria-label={`${u.label}: ${Math.round(share * 100)}% used`}>
              <rect width="100%" height="8" rx="4" className="track" />
              <rect width={`${share * 100}%`} height="8" rx="4" className={share >= 0.9 ? "bar warn" : "bar"} />
            </svg>
          </div>
        );
      })}
      <Section title="Plans">
        <DataTable
          caption="Plans"
          columns={[
            { key: "name", label: "Plan" },
            { key: "price", label: "Price" },
            { key: "tool_calls", label: "Tool calls", format: "count" },
            { key: "reports", label: "Reports", format: "count" },
            { key: "import_rows", label: "Imported rows", format: "count" },
          ]}
          rows={data.plans.map((p) => ({ name: p.id === data.plan.id ? `${p.name} (yours)` : p.name, price: price(p.priceUsdMonthly), ...p.limits }))}
        />
      </Section>
      <div className="row">
        {data.plans
          .filter((p) => p.upgradeUrl && p.priceUsdMonthly > data.plan.priceUsdMonthly)
          .map((p) => (
            <button key={p.id} className="primary" disabled={!data.billingConfigured || opening !== null} onClick={() => open(p.upgradeUrl!, p.id)}>
              {opening === p.id ? "Opening…" : `Upgrade to ${p.name} (opens Stripe)`}
            </button>
          ))}
      </div>
      {!data.canManage && <p className="muted">Only an Owner or Admin can change the plan.</p>}
      {data.canManage && !data.billingConfigured && <p className="muted">Billing isn't set up on this server yet.</p>}
    </div>
  );
}

export default PlanUsage;
