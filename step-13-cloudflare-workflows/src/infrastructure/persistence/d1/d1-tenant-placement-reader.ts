import type { TenantPlacementReader } from "../../../domain/ports/persistence/tenant-placement-reader";
import { SHARED_PLACEMENT, type TenantPlacement } from "../../../domain/tenant";

// Reads a company's tier from D1 (migration 0010). No row means shared, so
// a new company needs no write to start on the shared tier.
export class D1TenantPlacementReader implements TenantPlacementReader {
  constructor(private readonly db: D1Database) {}

  async placementOf(organizationId: string): Promise<TenantPlacement> {
    const row = await this.db
      .prepare(`SELECT "tier", "database" FROM "organization_database" WHERE "organizationId" = ?`)
      .bind(organizationId)
      .first<{ tier: "shared" | "dedicated"; database: string }>();
    return row ? { tier: row.tier, database: row.database } : SHARED_PLACEMENT;
  }
}
