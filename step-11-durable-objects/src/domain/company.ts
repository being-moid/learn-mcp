// A company's own settings (step 07): what makes one tenant's answers differ
// from another's without per-company code (book lesson 19.11).

export interface CompanySettings {
  /** ISO 4217 code, e.g. "USD": amounts are labelled with it (no conversion). */
  currency: string;
  /** The month the financial year starts, 1 (January) to 12. */
  fiscalYearStart: number;
  /** Orders at or above this total count as large. */
  salesThreshold: number;
  /** When and by whom they were last changed; absent while on the defaults. */
  updatedAt?: string;
  updatedBy?: string;
}

/** What every company starts with until an admin changes something. */
export const DEFAULT_SETTINGS: CompanySettings = { currency: "USD", fiscalYearStart: 1, salesThreshold: 1000 };

export type SettingsChange = Partial<Pick<CompanySettings, "currency" | "fiscalYearStart" | "salesThreshold">>;

/** A company the user belongs to, as list_my_companies shows it. */
export interface CompanySummary {
  name: string;
  /** True for the company this connection speaks for. */
  current: boolean;
}
