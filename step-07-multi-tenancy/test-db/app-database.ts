import type { Client } from "@neondatabase/serverless";
import { inTenantTransaction, type TenantDatabase } from "../src/infrastructure/persistence/neon/tenant-database";

// The database tests connect as the owner (its connection string comes from
// the Neon CLI; no other password lives on this machine), and then act exactly
// as the Worker does: inside forTenant's transaction, as stockroom_app, the
// role Hyperdrive logs in as. SET LOCAL ROLE lasts for the transaction only
// (Neon migration 0008 lets the owner switch to it). The owner itself has
// BYPASSRLS, so without the switch these tests wouldn't test RLS at all.

export function appDatabase(client: Client): TenantDatabase {
  return {
    forTenant: (organizationId, work) =>
      inTenantTransaction(client, organizationId, async (query) => {
        await query("SET LOCAL ROLE stockroom_app", []);
        return work(query);
      }),
  };
}

export const TEST_BRANCH = process.env.NEON_BRANCH ?? "step-07-dev";
