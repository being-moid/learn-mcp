import type { EventMessage, LoggedEvent } from "../../events";

/** One company's event log and its webhook subscriber index (built for that company only). */
export interface EventRepository {
  /**
   * Logs an order.created event once (a repeat with the same eventId returns
   * the row already logged), with the month's running total as of that order.
   */
  record(event: EventMessage): Promise<LoggedEvent>;
  /** Events after position `seq`, oldest first, at most `limit`. */
  after(seq: number, limit: number): Promise<LoggedEvent[]>;
  /** The newest position in the log (0 when empty). */
  latestSeq(): Promise<number>;
  /** The newest events, newest first. */
  recent(limit: number): Promise<LoggedEvent[]>;
  subscribers(name: string): Promise<Array<{ userId: string; subscriptionId: string }>>;
  addSubscriber(userId: string, subscriptionId: string, name: string, expiresAt: string): Promise<void>;
  removeSubscriber(userId: string, subscriptionId: string): Promise<void>;
}
