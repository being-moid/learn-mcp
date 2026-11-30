import type { CompanySettings } from "../../domain/company";
import type { SettingsCache } from "../../domain/ports/persistence/settings-cache";
import { tenantKey, type TenantContext } from "../../domain/tenant";

// One company's settings in Workers KV, under org:<orgId>:settings (built by
// tenantKey, so two companies can never share the entry). KV is eventually
// consistent: a change can take up to a minute to reach every location, so
// the entry also expires on its own, and the database stays the source of truth.
const TTL_SECONDS = 300;

export class KvSettingsCache implements SettingsCache {
  private readonly key: string;

  constructor(
    private readonly kv: KVNamespace,
    tenant: Pick<TenantContext, "orgId">,
  ) {
    this.key = tenantKey(tenant, "settings");
  }

  async get(): Promise<CompanySettings | null> {
    return this.kv.get<CompanySettings>(this.key, "json");
  }

  async put(settings: CompanySettings): Promise<void> {
    await this.kv.put(this.key, JSON.stringify(settings), { expirationTtl: TTL_SECONDS });
  }

  async clear(): Promise<void> {
    await this.kv.delete(this.key);
  }
}
