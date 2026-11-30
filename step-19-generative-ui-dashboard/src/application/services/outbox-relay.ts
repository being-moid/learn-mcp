import type { OutboxConsumer } from "../../domain/ports/outbox/outbox-consumer";
import type { OutboxStore } from "../../domain/ports/outbox/outbox-store";

// The outbox relay: the background worker that delivers recorded changes to
// their consumers. It runs on a schedule (every minute) and right after
// requests that changed something, never inside the change itself.
//
// For each consumer, in order of the log:
//   - events it doesn't care about are skipped (its position moves on);
//   - an event it handles moves its position on only after it succeeds;
//   - a failure stops that consumer at that event (keeping order) and is
//     retried on the next run; after MAX_ATTEMPTS it stops for a person to
//     look at, without holding up any other consumer.
// Delivery is at least once: a crash between handling and saving the new
// position repeats the event, so consumers are idempotent.

/** How far ahead a run looks for events a consumer handles, as a multiple of batchSize. */
const SCAN_FACTOR = 10;

export interface RelayResult {
  consumer: string;
  delivered: number;
  skipped: number;
  failed: boolean;
}

export interface OutboxRelayOptions {
  batchSize?: number;
  maxAttempts?: number;
  now?: () => Date;
}

export class OutboxRelay {
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly now: () => Date;

  constructor(
    private readonly store: OutboxStore,
    private readonly consumers: readonly OutboxConsumer[],
    options: OutboxRelayOptions = {},
  ) {
    this.batchSize = options.batchSize ?? 50;
    this.maxAttempts = options.maxAttempts ?? 10;
    this.now = options.now ?? (() => new Date());
  }

  /** One pass: up to `batchSize` handled events for each consumer. */
  async runOnce(): Promise<RelayResult[]> {
    const results: RelayResult[] = [];
    for (const consumer of this.consumers) results.push(await this.runConsumer(consumer));
    return results;
  }

  private async runConsumer(consumer: OutboxConsumer): Promise<RelayResult> {
    const result: RelayResult = { consumer: consumer.name, delivered: 0, skipped: 0, failed: false };
    const state = await this.store.consumer(consumer.name, consumer.startFrom, this.now().toISOString());
    if (state.failedAt) return { ...result, failed: true }; // stopped: needs a person

    // Progress is saved after every event the consumer handles, so a crash
    // repeats at most one delivery. Events it skips cost nothing to repeat,
    // so a run of them is saved in one write: each save is a D1 call, and a
    // Worker run may make only 50 subrequests. Only handled events count
    // towards batchSize; the scan looks further ahead for them.
    let saved = state.lastSeq;
    let position = saved;
    const save = async (to: number): Promise<boolean> => {
      if (to === saved) return true;
      if (!(await this.store.advance(consumer.name, saved, to, this.now().toISOString()))) return false; // another run moved it
      saved = to;
      return true;
    };
    for (const event of await this.store.eventsAfter(position, this.batchSize * SCAN_FACTOR)) {
      if (!consumer.handles(event.eventType)) {
        result.skipped++;
        position = event.seq;
        continue;
      }
      if (result.delivered >= this.batchSize) break;
      try {
        await consumer.handle(event);
      } catch (err) {
        if (!(await save(position))) return result; // keep the skips before it
        const attempts = state.attempts + 1;
        const failedAt = attempts >= this.maxAttempts ? this.now().toISOString() : null;
        const message = err instanceof Error ? err.message : String(err);
        await this.store.recordFailure(consumer.name, attempts, `event ${event.id} (${event.eventType}): ${message}`, failedAt, this.now().toISOString());
        return { ...result, failed: true };
      }
      result.delivered++;
      if (!(await save(event.seq))) return result;
      position = event.seq;
      state.attempts = 0;
    }
    if (!(await save(position))) return result;
    return result;
  }
}
