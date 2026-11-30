// Every Neon database that holds companies' business data, and the
// Hyperdrive binding the Worker reaches it through (TENANCY.md). The
// migration runner walks this list (`npm run db:migrate:all`), so every
// tenant database is always on the same schema version.
//
// Adding a dedicated company: create its database, add it here, run
// db:migrate:all and db:connect-hyperdrive, bind the new config in
// wrangler.jsonc, then point its organization_database row in D1 at it.

export interface TenantDatabase {
  /** The Neon database's name on the step's branch. */
  database: string;
  /** The Hyperdrive binding (wrangler.jsonc) the Worker uses for it. */
  binding: string;
  tier: "shared" | "dedicated";
}

export const TENANT_DATABASES: readonly TenantDatabase[] = [
  { database: "neondb", binding: "HYPERDRIVE", tier: "shared" },
  { database: "stockroom_enterprise", binding: "HYPERDRIVE_ENTERPRISE", tier: "dedicated" },
];
