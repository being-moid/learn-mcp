import type { CompanySettings } from "../../company";

/** A cache of one company's settings in front of the database (Workers KV in the Worker). */
export interface SettingsCache {
  get(): Promise<CompanySettings | null>;
  put(settings: CompanySettings): Promise<void>;
  /** Dropped on every change, so the next read goes to the database. */
  clear(): Promise<void>;
}
