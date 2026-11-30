import type { CompanySettings } from "../../../domain/company";
import type { SettingsRepository } from "../../../domain/ports/persistence/settings-repository";
import type { TenantDatabase } from "./tenant-database";

// company_settings (Neon migration 0009), in the company's own database as
// the router picks it, through forTenant like every business query: row-level
// security keeps one company's row out of another's reach, and org_id = $1
// says the same in the SQL.
export class SqlSettingsRepository implements SettingsRepository {
  constructor(
    private readonly db: TenantDatabase,
    private readonly organizationId: string,
  ) {}

  get(): Promise<CompanySettings | null> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const [row] = await query(
        `SELECT currency, fiscal_year_start, sales_threshold, updated_at, updated_by FROM company_settings WHERE org_id = $1`,
        [this.organizationId],
      );
      return row ? toSettings(row) : null;
    });
  }

  save(settings: CompanySettings, userId: string): Promise<CompanySettings> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const [row] = await query(
        `INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id) DO UPDATE SET currency = EXCLUDED.currency, fiscal_year_start = EXCLUDED.fiscal_year_start,
           sales_threshold = EXCLUDED.sales_threshold, updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING currency, fiscal_year_start, sales_threshold, updated_at, updated_by`,
        [this.organizationId, settings.currency, settings.fiscalYearStart, settings.salesThreshold, userId],
      );
      return toSettings(row);
    });
  }
}

function toSettings(row: Record<string, unknown>): CompanySettings {
  return {
    currency: String(row.currency),
    fiscalYearStart: Number(row.fiscal_year_start),
    salesThreshold: Number(row.sales_threshold),
    updatedAt: new Date(row.updated_at as string).toISOString(),
    updatedBy: String(row.updated_by),
  };
}
