import { HyperdriveTenantDatabase, type TenantDatabase } from "./tenant-database";
import type { HyperdriveBinding } from "./postgres-client";
import type { TenantContext } from "../../../domain/tenant";

// The tenant router (step 07): the ONE place that turns a tenant context
// into a database connection. Shared-tier companies go to the shared
// database; a dedicated company goes to its own, through its own Hyperdrive
// config. Both are reached the same way (forTenant, as stockroom_app, under
// row-level security), so no repository or tool knows which tier it's on.
//
// The binding name comes from D1 (organization_database), never from a
// request. A name that isn't one of the bindings below is refused rather
// than falling back to the shared database: a dedicated company's queries
// must never land among everyone else's by mistake.

export type TenantBindings = Record<string, HyperdriveBinding | undefined>;

/** The Hyperdrive bindings that hold companies' business data (db/lib/tenant-databases.ts lists the same). */
export const TENANT_BINDINGS = ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"] as const;

export function routeTenant(tenant: Pick<TenantContext, "database" | "tier">, bindings: TenantBindings): TenantDatabase {
  const allowed = (TENANT_BINDINGS as readonly string[]).includes(tenant.database);
  const hyperdrive = allowed ? bindings[tenant.database] : undefined;
  if (!hyperdrive) throw new Error(`No tenant database is bound as "${tenant.database}" (tier ${tenant.tier}).`);
  return new HyperdriveTenantDatabase(hyperdrive);
}
