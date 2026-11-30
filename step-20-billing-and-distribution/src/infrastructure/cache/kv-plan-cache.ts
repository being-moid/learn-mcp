import type { CompanyPlan, Plan } from "../../domain/billing";
import { tenantKey } from "../../domain/tenant";

// A company's plan and the plan list, cached in Workers KV under
// org:<orgId>:plan for a minute (step 20), so the plan check on every tool
// call doesn't cost two Neon queries. The webhook clears the entry when the
// plan changes; KV may take up to a minute to see that everywhere, so a plan
// change applies within a minute. Neon stays the source of truth.

const TTL_SECONDS = 60;

export interface CachedPlan {
  companyPlan: CompanyPlan;
  plans: Plan[];
}

export class KvPlanCache {
  constructor(private readonly kv: KVNamespace) {}

  private key(orgId: string) {
    return tenantKey({ orgId }, "plan");
  }

  get(orgId: string): Promise<CachedPlan | null> {
    return this.kv.get<CachedPlan>(this.key(orgId), "json");
  }

  async put(orgId: string, value: CachedPlan): Promise<void> {
    await this.kv.put(this.key(orgId), JSON.stringify(value), { expirationTtl: TTL_SECONDS });
  }

  async clear(orgId: string): Promise<void> {
    await this.kv.delete(this.key(orgId));
  }
}
