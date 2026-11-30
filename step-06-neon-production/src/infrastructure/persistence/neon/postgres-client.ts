import type pg from "pg";

// One Postgres connection, through Cloudflare Hyperdrive.
//
// Why a classic driver now: in step 05 the Worker sent each query to Neon as
// an HTTPS request (Neon's serverless driver), because opening a Postgres
// connection from a Worker costs a TCP, TLS and authentication round trip
// every time. Hyperdrive removes that cost: it keeps a pool of connections
// open near the database, and the Worker connects to Hyperdrive instead,
// which answers from inside Cloudflare's network. So a tool call can open a
// real connection, run a transaction (BEGIN, set the company, queries,
// COMMIT) and close it, and the pool absorbs the rest.
//
// The connection never outlives the work it was opened for: nothing is kept
// in module scope between requests (book lesson 17.4).

/** What a Hyperdrive binding gives the Worker: a connection string to Hyperdrive, not to Neon. */
export interface HyperdriveBinding {
  connectionString: string;
}

/**
 * pg, loaded the first time a connection is opened. Wrangler bundles it like
 * any import; loading it late keeps it out of the Workers-runtime tests, which
 * never connect (they use fixed stand-ins) and whose test runner can't load
 * pg's CommonJS files.
 */
async function loadPg(): Promise<typeof pg> {
  const { default: driver } = await import("pg");
  // A Postgres `date` has no time zone, but pg turns it into a JS Date at
  // local midnight. Keep it as the text Postgres sends ("2026-03-12"). 1082 is
  // `date`. (A fixed setting of the driver, not request state.)
  driver.types.setTypeParser(1082, (value: string) => value);
  return driver;
}

/** Opens a connection, runs `work`, and always closes it. */
export async function withClient<T>(hyperdrive: HyperdriveBinding, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const { Client } = await loadPg();
  const client = new Client({ connectionString: hyperdrive.connectionString });
  await client.connect();
  try {
    return await work(client);
  } finally {
    // Ending gives the connection back to Hyperdrive's pool.
    await client.end().catch(() => {});
  }
}
