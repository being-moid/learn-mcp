import type { EventRepository } from "../../../domain/ports/persistence/event-repository";
import type { EventMessage, LoggedEvent } from "../../../domain/events";

// Stands in for company_events and event_subscribers in the Workers-runtime
// tests (DATABASE_FOR_TESTS=memory), keyed by company. The month's running
// total is kept per company and month, from the events logged.
// Test-only: it keeps rows in memory.

const logs = new Map<string, LoggedEvent[]>();
const subs = new Map<string, Array<{ userId: string; subscriptionId: string; name: string }>>();
let nextSeq = 1;

export class MemoryEventRepository implements EventRepository {
  constructor(private readonly organizationId: string) {}

  private log(): LoggedEvent[] {
    if (!logs.has(this.organizationId)) logs.set(this.organizationId, []);
    return logs.get(this.organizationId)!;
  }

  async record(event: EventMessage): Promise<LoggedEvent> {
    const existing = this.log().find((e) => e.eventId === event.eventId);
    if (existing) return existing;
    const month = event.data.orderDate.slice(0, 7);
    const before = this.log().filter((e) => e.data.month === month).reduce((s, e) => s + e.data.total, 0);
    const logged: LoggedEvent = {
      seq: nextSeq++,
      eventId: event.eventId,
      name: "order.created",
      data: { ...event.data, month, monthTotal: Math.round((before + event.data.total) * 100) / 100 },
      occurredAt: event.occurredAt,
    };
    this.log().push(logged);
    return logged;
  }

  async after(seq: number, limit: number): Promise<LoggedEvent[]> {
    return this.log().filter((e) => e.seq > seq).slice(0, limit);
  }

  async latestSeq(): Promise<number> {
    return this.log().at(-1)?.seq ?? 0;
  }

  async recent(limit: number): Promise<LoggedEvent[]> {
    return [...this.log()].reverse().slice(0, limit);
  }

  async subscribers(name: string) {
    return (subs.get(this.organizationId) ?? []).filter((s) => s.name === name).map(({ userId, subscriptionId }) => ({ userId, subscriptionId }));
  }

  async addSubscriber(userId: string, subscriptionId: string, name: string, _expiresAt: string): Promise<void> {
    const list = (subs.get(this.organizationId) ?? []).filter((s) => !(s.userId === userId && s.subscriptionId === subscriptionId));
    subs.set(this.organizationId, [...list, { userId, subscriptionId, name }]);
  }

  async removeSubscriber(userId: string, subscriptionId: string): Promise<void> {
    subs.set(this.organizationId, (subs.get(this.organizationId) ?? []).filter((s) => !(s.userId === userId && s.subscriptionId === subscriptionId)));
  }
}
