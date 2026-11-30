import type { BusinessDatabaseStatus, BusinessDatabaseStatusReader } from "../../../domain/ports/persistence/business-database-status";
import type { TenantDatabase } from "./tenant-database";

// Reads the status from Neon: one query proves the connection works, and the
// migration runner's own table (db/migrate.ts creates public.schema_migrations)
// says which migrations have run. Fixed SQL only; nothing from the model.
// It goes through forTenant like every tool, though the table holds no
// company's rows, so there is one way in.
export class NeonDatabaseStatusReader implements BusinessDatabaseStatusReader {
  constructor(
    private readonly db: TenantDatabase,
    private readonly organizationId: string,
  ) {}

  status(): Promise<BusinessDatabaseStatus> {
    return this.db.forTenant(this.organizationId, async (query) => {
      // to_regclass is NULL until the runner has made the table (no migrations yet).
      const [{ ready }] = (await query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ready", [])) as Array<{ ready: boolean }>;
      if (!ready) return { migrations: [] };
      const rows = (await query("SELECT name, applied_at FROM public.schema_migrations ORDER BY name", [])) as Array<{ name: string; applied_at: string | Date }>;
      return { migrations: rows.map((r) => ({ name: r.name, appliedAt: new Date(r.applied_at).toISOString() })) };
    });
  }
}
