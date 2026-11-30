import type { CompanySettings } from "../../../domain/company";
import type { SettingsRepository } from "../../../domain/ports/persistence/settings-repository";

// Stands in for company_settings in the Workers-runtime tests
// (DATABASE_FOR_TESTS=memory). Test-only: it keeps rows in the isolate's
// memory, keyed by company, so a change made in one request is seen by the
// next one in the same test run. The real Worker never keeps data in memory
// between requests; its settings live in Neon (SqlSettingsRepository).
const rows = new Map<string, CompanySettings>();

export class MemorySettingsRepository implements SettingsRepository {
  constructor(private readonly organizationId: string) {}

  async get(): Promise<CompanySettings | null> {
    return rows.get(this.organizationId) ?? null;
  }

  async save(settings: CompanySettings, userId: string): Promise<CompanySettings> {
    const saved = { ...settings, updatedAt: new Date().toISOString(), updatedBy: userId };
    rows.set(this.organizationId, saved);
    return saved;
  }
}
