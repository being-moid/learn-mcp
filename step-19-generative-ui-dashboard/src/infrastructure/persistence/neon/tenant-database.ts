import { inSpan } from "../../observability/telemetry";
import { withClient, type HyperdriveBinding } from "./postgres-client";

// The ONE way the Worker touches business rows: forTenant (book lesson 19.9).
//
//   BEGIN
//   SELECT set_config('app.tenant_id', $1, true)   -- the caller's company
//   ... the tool's queries ...
//   COMMIT                                         -- or ROLLBACK on error
//
// Row-level security (Neon migration 0007) shows and accepts only rows whose
// org_id equals app.tenant_id. The `true` makes the setting last for this
// transaction only: Hyperdrive hands the same connection to other requests
// later, and a company left set on it would be the next caller's company.
// The company comes from the verified membership only (it's never a tool
// input) and goes in as a parameter, never pasted into SQL.
//
// With no company set, current_setting returns NULL and every policy matches
// nothing, so a query that somehow runs outside forTenant sees no rows.

/** Runs one parameterized statement and returns its rows. */
export type QueryFn = (text: string, params: unknown[]) => Promise<Array<Record<string, unknown>>>;

export interface TenantDatabase {
  /** Runs `work` in one transaction with the company set; everything commits or nothing does. */
  forTenant<T>(organizationId: string, work: (query: QueryFn) => Promise<T>): Promise<T>;
}

/** Any connected Postgres client (pg's in the Worker, Neon's WebSocket one in the database tests). */
export interface SqlClient {
  query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/** forTenant on any connected client: shared by the Worker and the database tests. */
export async function inTenantTransaction<T>(client: SqlClient, organizationId: string, work: (query: QueryFn) => Promise<T>): Promise<T> {
  if (!organizationId) throw new Error("forTenant needs a company."); // never run unscoped
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [organizationId]);
    const result = await work(async (text, params) => (await client.query(text, params)).rows);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

/** The Worker's TenantDatabase: a connection from Hyperdrive (as stockroom_app) per call. */
export class HyperdriveTenantDatabase implements TenantDatabase {
  constructor(private readonly hyperdrive: HyperdriveBinding) {}

  forTenant<T>(organizationId: string, work: (query: QueryFn) => Promise<T>): Promise<T> {
    // A custom span per transaction (step 17), so a trace shows how long each
    // tool call spent in Neon. Connecting is inside it: Hyperdrive's pool
    // makes that quick, and a slow connect is worth seeing.
    return inSpan("neon transaction", { "db.system": "postgresql", "db.role": "stockroom_app", "stockroom.org": organizationId }, () =>
      withClient(this.hyperdrive, (client) => inTenantTransaction(client, organizationId, work)),
    );
  }
}
