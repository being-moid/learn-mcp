import type { TransactionFn } from "../../readmodel/neon-readmodel-consumer";
import { inSpan } from "../../observability/telemetry";
import { withClient, type HyperdriveBinding } from "./postgres-client";

/**
 * The read-model consumer's TransactionFn: its statements in ONE transaction
 * (all apply or none do), on a connection from the projector's Hyperdrive
 * config. That config logs in as stockroom_projector, which can write the
 * read models and the inbox and nothing else (Neon migration 0007): the relay
 * runs on a schedule with no user behind it, so it gets its own identity with
 * the least it needs.
 */
export function projectorTransaction(hyperdrive: HyperdriveBinding): TransactionFn {
  return (statements) =>
    inSpan("neon projector transaction", { "db.system": "postgresql", "db.role": "stockroom_projector", "db.statements": statements.length }, () => withClient(hyperdrive, async (client) => {
      await client.query("BEGIN");
      try {
        for (const s of statements) await client.query(s.text, s.params);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    }));
}
