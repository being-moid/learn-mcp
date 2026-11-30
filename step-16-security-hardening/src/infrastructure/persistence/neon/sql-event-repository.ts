import type { EventRepository } from "../../../domain/ports/persistence/event-repository";
import type { EventMessage, LoggedEvent, OrderCreatedData } from "../../../domain/events";
import type { TenantDatabase } from "./tenant-database";

// company_events and event_subscribers (Neon migration 0015), in the
// company's own database as the router picks it, through forTenant under
// row-level security.
export class SqlEventRepository implements EventRepository {
  constructor(
    private readonly db: TenantDatabase,
    private readonly organizationId: string,
  ) {}

  record(event: EventMessage): Promise<LoggedEvent> {
    return this.db.forTenant(this.organizationId, async (query) => {
      // The month's total up to and including THIS order (by order ID), so the
      // figure is the same however late the event is logged, and a threshold
      // crossing is pinned to exactly one order.
      const [totals] = await query(
        `WITH this_order AS (SELECT order_id, order_date FROM orders WHERE org_id = $1 AND order_number = $2)
         SELECT to_char(t.order_date, 'YYYY-MM') AS month, coalesce(sum(i.quantity * i.unit_price), 0) AS month_total
         FROM this_order t
         JOIN orders o ON o.org_id = $1 AND date_trunc('month', o.order_date) = date_trunc('month', t.order_date) AND o.order_id <= t.order_id
         JOIN order_items i ON i.org_id = $1 AND i.order_id = o.order_id
         GROUP BY t.order_date`,
        [this.organizationId, event.data.orderNumber],
      );
      const data: OrderCreatedData = {
        ...event.data,
        month: totals ? String(totals.month) : event.data.orderDate.slice(0, 7),
        monthTotal: totals ? Number(totals.month_total) : event.data.total,
      };
      await query(
        `INSERT INTO company_events (org_id, event_id, name, data, occurred_at) VALUES ($1, $2, $3, $4::jsonb, $5)
         ON CONFLICT (org_id, event_id) DO NOTHING`,
        [this.organizationId, event.eventId, event.name, JSON.stringify(data), event.occurredAt],
      );
      const [row] = await query(`SELECT seq, event_id, name, data, occurred_at FROM company_events WHERE org_id = $1 AND event_id = $2`, [
        this.organizationId,
        event.eventId,
      ]);
      return toEvent(row);
    });
  }

  after(seq: number, limit: number): Promise<LoggedEvent[]> {
    return this.db.forTenant(this.organizationId, async (query) =>
      (await query(`SELECT seq, event_id, name, data, occurred_at FROM company_events WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`, [this.organizationId, seq, limit])).map(toEvent),
    );
  }

  latestSeq(): Promise<number> {
    return this.db.forTenant(this.organizationId, async (query) => Number((await query(`SELECT coalesce(max(seq), 0) AS seq FROM company_events WHERE org_id = $1`, [this.organizationId]))[0].seq));
  }

  recent(limit: number): Promise<LoggedEvent[]> {
    return this.db.forTenant(this.organizationId, async (query) =>
      (await query(`SELECT seq, event_id, name, data, occurred_at FROM company_events WHERE org_id = $1 ORDER BY seq DESC LIMIT $2`, [this.organizationId, limit])).map(toEvent),
    );
  }

  subscribers(name: string): Promise<Array<{ userId: string; subscriptionId: string }>> {
    return this.db.forTenant(this.organizationId, async (query) =>
      (await query(`SELECT user_id, subscription_id FROM event_subscribers WHERE org_id = $1 AND name = $2 AND (expires_at IS NULL OR expires_at > now())`, [this.organizationId, name])).map((r) => ({
        userId: String(r.user_id),
        subscriptionId: String(r.subscription_id),
      })),
    );
  }

  addSubscriber(userId: string, subscriptionId: string, name: string, expiresAt: string): Promise<void> {
    return this.db.forTenant(this.organizationId, async (query) => {
      await query(
        `INSERT INTO event_subscribers (org_id, user_id, subscription_id, name, expires_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, user_id, subscription_id) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
        [this.organizationId, userId, subscriptionId, name, expiresAt],
      );
    });
  }

  removeSubscriber(userId: string, subscriptionId: string): Promise<void> {
    return this.db.forTenant(this.organizationId, async (query) => {
      await query(`DELETE FROM event_subscribers WHERE org_id = $1 AND user_id = $2 AND subscription_id = $3`, [this.organizationId, userId, subscriptionId]);
    });
  }
}

function toEvent(r: Record<string, unknown>): LoggedEvent {
  return {
    seq: Number(r.seq),
    eventId: String(r.event_id),
    name: "order.created",
    data: r.data as OrderCreatedData,
    occurredAt: new Date(r.occurred_at as string).toISOString(),
  };
}
