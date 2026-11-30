import { can, type Membership } from "../../domain/entities/membership";
import { DEFAULT_SETTINGS, type CompanySettings, type CompanySummary, type SettingsChange } from "../../domain/company";
import { ForbiddenError, GuardrailError } from "../../domain/errors";
import type { MembershipReader } from "../../domain/ports/persistence/membership-reader";
import type { SettingsCache } from "../../domain/ports/persistence/settings-cache";
import type { SettingsRepository } from "../../domain/ports/persistence/settings-repository";

// The caller's company: which companies they belong to, and their company's
// settings. Everything is built for the company in the caller's token, so
// nothing here takes a company: reading another company's settings isn't a
// call that can be made. Switching companies isn't one either: a token
// speaks for one company, so the user reconnects to work in another.

export interface CompanyServiceDependencies {
  memberships: MembershipReader;
  settings: SettingsRepository;
  cache: SettingsCache;
}

export class CompanyService {
  constructor(
    private readonly deps: CompanyServiceDependencies,
    private readonly caller: Membership,
  ) {}

  /** The user's companies, the current one marked. Only names: no IDs to pass anywhere. */
  async listMyCompanies(): Promise<CompanySummary[]> {
    const ids = await this.deps.memberships.organizationsOf(this.caller.userId);
    const companies = await Promise.all(
      ids.map(async (id) => ({ name: (await this.deps.memberships.organizationName(id)) ?? "(unnamed company)", current: id === this.caller.organizationId })),
    );
    return companies.sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));
  }

  /** The settings, from the cache when it has them. Any member may read them. */
  async getSettings(): Promise<CompanySettings> {
    const cached = await this.deps.cache.get().catch(() => null); // a cache failure just means a database read
    if (cached) return cached;
    const stored = (await this.deps.settings.get()) ?? DEFAULT_SETTINGS;
    await this.deps.cache.put(stored).catch(() => {});
    return stored;
  }

  /** Changes some settings (admins only: settings:manage). Clears the cache so every reader sees the change. */
  async updateSettings(change: SettingsChange): Promise<CompanySettings> {
    if (!can(this.caller, "settings:manage")) throw new ForbiddenError("settings:manage");
    if (change.currency === undefined && change.fiscalYearStart === undefined && change.salesThreshold === undefined) {
      throw new GuardrailError("Say what to change: currency, fiscal_year_start or sales_threshold.");
    }
    const current = (await this.deps.settings.get()) ?? DEFAULT_SETTINGS;
    const next: CompanySettings = {
      currency: change.currency?.toUpperCase() ?? current.currency,
      fiscalYearStart: change.fiscalYearStart ?? current.fiscalYearStart,
      salesThreshold: change.salesThreshold ?? current.salesThreshold,
    };
    const saved = await this.deps.settings.save(next, this.caller.userId);
    // Cleared after the write commits: a reader in between still sees the old
    // value from the cache, never a value that was rolled back.
    await this.deps.cache.clear();
    return saved;
  }
}
