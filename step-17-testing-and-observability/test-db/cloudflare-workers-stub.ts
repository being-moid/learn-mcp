// What the database tests (plain Node, not the Workers runtime) get for
// "cloudflare:workers": nothing traces, and nothing else from it is used by
// the SQL code under test. Wired up in vitest.db.config.ts.
export const tracing = undefined;
export const env = {};
export class DurableObject {}
