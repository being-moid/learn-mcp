import { DurableObject } from "cloudflare:workers";
import { DRAFT_LIMITS, DRAFT_TTL_MS, EMPTY_DRAFT, RATE_LIMIT, READ_RATE_LIMIT, type Draft, type DraftLine, type RateDecision, type RateKind } from "../../domain/drafts";
import type { EventOccurrence } from "../../domain/events";
import { signWebhook, type DeliveryOutcome, type DeliveryStatus, type WebhookSubscription } from "../../domain/webhooks";

// UserState (step 11): one Durable Object per signed-in user in each company,
// named org:<orgId>:user:<userId> by tenantObjectName from the verified
// token (state.ts), never from tool input. It holds two small things that
// must be exactly right however many requests arrive at once:
//
//   - a draft order, built over several tool calls;
//   - a rate limit: at most 20 write-tool calls a minute.
//
// Every request for one name reaches this one object, and it handles them
// one at a time, so two calls can't both read the same count and both pass.
// The /mcp handler stays stateless: it's this object, not an MCP session,
// that remembers. (The deprecated McpAgent kept one Durable Object per MCP
// session; here the state belongs to the user, whichever client or session
// they use.)
//
// From step 15 it also holds the user's webhook subscriptions to events
// (callback URL, the client's signing secret, arguments, expiry), and does the
// delivering: it signs each POST, remembers which events each subscription
// already received (so a retried queue message isn't sent twice), and keeps a
// delivery status the client sees when it refreshes.
//
// Storage is the object's own SQLite-backed key-value store. When nothing
// calls it, the object is evicted from memory; its storage stays, and an
// alarm wakes it to clear a draft left untouched for 24 hours.

const DRAFT = "draft";
const CALLS = "calls"; // timestamps (ms) of recent write calls
const READS = "reads"; // timestamps (ms) of recent read calls (step 16)

export class UserState extends DurableObject {
  async draft(): Promise<Draft> {
    return (await this.ctx.storage.get<Draft>(DRAFT)) ?? EMPTY_DRAFT;
  }

  async addToDraft(line: DraftLine, customer?: string): Promise<Draft> {
    const current = await this.draft();
    const lines = [...current.lines];
    const existing = lines.find((l) => l.product.toLowerCase() === line.product.toLowerCase());
    if (existing) existing.quantity = Math.min(existing.quantity + line.quantity, DRAFT_LIMITS.quantity);
    else {
      if (lines.length >= DRAFT_LIMITS.lines) throw new RangeError(`The draft already has ${DRAFT_LIMITS.lines} lines, the most an order can have.`);
      lines.push({ product: line.product, quantity: Math.min(line.quantity, DRAFT_LIMITS.quantity) });
    }
    const draft: Draft = { customer: customer ?? current.customer, lines, updatedAt: new Date().toISOString() };
    await this.ctx.storage.put(DRAFT, draft);
    // Every change pushes the clean-up back to 24 hours from now.
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
    return draft;
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete(DRAFT);
    await this.ctx.storage.deleteAlarm();
  }

  /**
   * A sliding window per kind: write-tool calls (20 a minute) and, from step
   * 16, read-tool calls (120 a minute) are counted separately.
   */
  async takeRateToken(kind: RateKind = "write"): Promise<RateDecision> {
    const limit = kind === "write" ? RATE_LIMIT : READ_RATE_LIMIT;
    const key = kind === "write" ? CALLS : READS;
    const now = Date.now();
    const recent = ((await this.ctx.storage.get<number[]>(key)) ?? []).filter((t) => t > now - limit.windowMs);
    if (recent.length >= limit.calls) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + limit.windowMs - now) / 1000)) };
    }
    recent.push(now);
    await this.ctx.storage.put(key, recent);
    return { allowed: true };
  }

  // ---- Webhook subscriptions (step 15) ----

  async saveWebhook(sub: WebhookSubscription): Promise<DeliveryStatus> {
    const existing = await this.ctx.storage.get<StoredWebhook>(`webhook:${sub.id}`);
    // A refresh reactivates delivery (the client is alive) and keeps the history.
    const status: DeliveryStatus = { ...(existing?.status ?? { lastDeliveryAt: null, lastError: null }), active: true };
    delete status.failedSince;
    await this.ctx.storage.put(`webhook:${sub.id}`, { sub, status, delivered: existing?.delivered ?? [], failures: 0 } satisfies StoredWebhook);
    return status;
  }

  async removeWebhook(id: string): Promise<void> {
    await this.ctx.storage.delete(`webhook:${id}`);
  }

  async webhook(id: string): Promise<{ sub: WebhookSubscription; status: DeliveryStatus } | null> {
    const stored = await this.ctx.storage.get<StoredWebhook>(`webhook:${id}`);
    return stored ? { sub: stored.sub, status: stored.status } : null;
  }

  /** POSTs one occurrence to the subscription's URL, signed, unless it was already delivered. */
  async deliver(id: string, occurrence: EventOccurrence): Promise<DeliveryOutcome> {
    const stored = await this.ctx.storage.get<StoredWebhook>(`webhook:${id}`);
    if (!stored) return "missing";
    if (Date.parse(stored.sub.expiresAt) < Date.now()) {
      await this.ctx.storage.delete(`webhook:${id}`);
      return "expired";
    }
    if (stored.delivered.includes(occurrence.eventId)) return "duplicate";
    const result = await post(stored.sub, occurrence);
    if (result === null) {
      stored.delivered = [...stored.delivered, occurrence.eventId].slice(-200);
      stored.status = { active: true, lastDeliveryAt: new Date().toISOString(), lastError: null };
      stored.failures = 0;
    } else {
      stored.failures++;
      stored.status = {
        ...stored.status,
        lastError: result,
        failedSince: stored.status.failedSince ?? new Date().toISOString(),
        // Suspended after repeated failures; a refresh (events/subscribe) resumes it.
        active: stored.failures < 10,
      };
    }
    await this.ctx.storage.put(`webhook:${id}`, stored);
    return result === null ? "delivered" : "failed";
  }

  /** Ends a subscription the user may no longer have (removed from the company): tells the endpoint, then forgets it. */
  async terminateWebhook(id: string, message: string): Promise<void> {
    const stored = await this.ctx.storage.get<StoredWebhook>(`webhook:${id}`);
    if (!stored) return;
    await post(stored.sub, { type: "terminated", error: { code: -32003, message } }).catch(() => null);
    await this.ctx.storage.delete(`webhook:${id}`);
  }

  /** Runs when the alarm set by addToDraft goes off: clears a draft nobody touched for a day. */
  async alarm(): Promise<void> {
    const draft = await this.draft();
    if (draft.updatedAt && Date.now() - Date.parse(draft.updatedAt) >= DRAFT_TTL_MS - 1000) await this.ctx.storage.delete(DRAFT);
  }
}

interface StoredWebhook {
  sub: WebhookSubscription;
  status: DeliveryStatus;
  /** The last 200 eventIds delivered, so a redelivered queue message is a no-op. */
  delivered: string[];
  failures: number;
}

/** One signed Standard Webhooks POST; null on a 2xx, otherwise the error category the spec allows. */
async function post(sub: WebhookSubscription, body: unknown): Promise<DeliveryStatus["lastError"]> {
  const id = `msg_${crypto.randomUUID().replace(/-/g, "")}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const text = JSON.stringify(body);
  try {
    const res = await fetch(sub.url, {
      method: "POST",
      redirect: "manual", // never follow a redirect to somewhere else
      signal: AbortSignal.timeout(10_000),
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": await signWebhook(sub.secret, id, timestamp, text),
        "x-mcp-subscription-id": sub.id,
      },
      body: text,
    });
    if (res.status >= 200 && res.status < 300) return null;
    return res.status >= 500 ? "http_5xx" : "http_4xx";
  } catch (err) {
    return err instanceof Error && err.name === "TimeoutError" ? "timeout" : "connection_refused";
  }
}
