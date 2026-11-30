import type { CompanySettings } from "../../company";

/** One company's settings, in its own business database (built for that company only). */
export interface SettingsRepository {
  /** The stored settings, or null while the company is on the defaults. */
  get(): Promise<CompanySettings | null>;
  /** Stores the whole set (an upsert) and returns what was stored. */
  save(settings: CompanySettings, userId: string): Promise<CompanySettings>;
}
