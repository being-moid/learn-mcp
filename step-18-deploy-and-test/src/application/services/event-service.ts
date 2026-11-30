import { can, type Membership } from "../../domain/entities/membership";
import { ForbiddenError, GuardrailError } from "../../domain/errors";
import {
  decodeCursor,
  encodeCursor,
  EVENT_TYPES,
  isEventName,
  occurrencesFor,
  parseArguments,
  type EventName,
  type EventOccurrence,
  type LoggedEvent,
} from "../../domain/events";
import type { EventRepository } from "../../domain/ports/persistence/event-repository";
import type { WebhookStore } from "../../domain/ports/state/webhook-store";
import { checkWebhookSecret, checkWebhookUrl, WEBHOOK_TTL, type DeliveryStatus } from "../../domain/webhooks";

// The Events extension for the caller (step 15): list the event types, poll
// for occurrences, and subscribe a webhook. Everything is for the caller's
// company: the log is read through a repository built for it, and webhook
// subscriptions live in the caller's own UserState object. The company is
// never an argument.

const POLL_SCAN = 200; // log rows looked at per poll
const NEXT_POLL_MS = 30_000;

export interface PollResult {
  events: EventOccurrence[];
  cursor: string;
  truncated: boolean;
  hasMore: boolean;
  nextPollMs: number;
}

export class EventService {
  constructor(
    private readonly events: EventRepository,
    private readonly webhooks: WebhookStore,
    private readonly caller: Membership,
  ) {}

  list() {
    this.require();
    return EVENT_TYPES;
  }

  async poll(name: unknown, rawArgs: unknown, cursor: unknown, maxEvents?: number): Promise<PollResult> {
    this.require();
    const event = checkName(name);
    const args = guard(() => parseArguments(event, rawArgs));
    // null = start from now: no events, and the current end of the log.
    if (cursor === null || cursor === undefined) return { events: [], cursor: encodeCursor(await this.events.latestSeq()), truncated: false, hasMore: false, nextPollMs: NEXT_POLL_MS };
    if (typeof cursor !== "string") throw new GuardrailError("cursor must be a string or null");
    const from = guard(() => decodeCursor(cursor));
    const max = Math.min(Math.max(maxEvents ?? 50, 1), 100);
    const rows = await this.events.after(from, POLL_SCAN);
    const found: EventOccurrence[] = [];
    let position = from;
    for (const row of rows) {
      const occurrences = occurrencesFor(event, args, row);
      if (found.length + occurrences.length > max) break;
      found.push(...occurrences);
      position = row.seq;
    }
    const hasMore = position < (rows.at(-1)?.seq ?? from) || rows.length === POLL_SCAN;
    return { events: found, cursor: encodeCursor(position), truncated: false, hasMore, nextPollMs: NEXT_POLL_MS };
  }

  async subscribe(params: { name: unknown; arguments?: unknown; delivery?: { mode?: unknown; url?: unknown; secret?: unknown }; ttlMs?: number | null }) {
    this.require();
    const event = checkName(params.name);
    const args = guard(() => parseArguments(event, params.arguments));
    if (params.delivery?.mode !== undefined && params.delivery.mode !== "webhook") throw new GuardrailError("events/subscribe is for webhook delivery only");
    const url = guard(() => checkWebhookUrl(String(params.delivery?.url ?? "")));
    const secret = guard(() => checkWebhookSecret(params.delivery?.secret));
    // The grant: the client's suggestion within 1 minute to 24 hours (a null,
    // "no expiry", request still gets 24 hours: this server keeps no
    // never-expiring subscriptions).
    const ttl = Math.min(Math.max(params.ttlMs ?? WEBHOOK_TTL.defaultMs, WEBHOOK_TTL.minMs), WEBHOOK_TTL.maxMs);
    const expiresAt = new Date(Date.now() + ttl).toISOString();
    const id = await subscriptionId(this.caller, url, event, args);
    const status: DeliveryStatus = await this.webhooks.saveWebhook({ id, name: event, arguments: args, url, secret, expiresAt });
    await this.events.addSubscriber(this.caller.userId, id, event, expiresAt);
    return { id, refreshBefore: expiresAt, cursor: encodeCursor(await this.events.latestSeq()), truncated: false, deliveryStatus: status };
  }

  async unsubscribe(params: { name: unknown; arguments?: unknown; delivery?: { url?: unknown } }): Promise<void> {
    this.require();
    const event = checkName(params.name);
    const args = guard(() => parseArguments(event, params.arguments));
    const url = guard(() => checkWebhookUrl(String(params.delivery?.url ?? "")));
    const id = await subscriptionId(this.caller, url, event, args);
    await this.webhooks.removeWebhook(id);
    await this.events.removeSubscriber(this.caller.userId, id);
  }

  /** The fallback tool: the company's latest events, newest first. */
  async recent(limit: number): Promise<LoggedEvent[]> {
    this.require();
    return this.events.recent(limit);
  }

  private require(): void {
    if (!can(this.caller, "sales:read")) throw new ForbiddenError("sales:read");
  }
}

function checkName(name: unknown): EventName {
  if (!isEventName(name)) throw new GuardrailError(`No event type "${String(name)}". Ask events/list.`);
  return name;
}

function guard<T>(run: () => T): T {
  try {
    return run();
  } catch (err) {
    if (err instanceof RangeError) throw new GuardrailError(err.message);
    throw err;
  }
}

/** Deterministic over (company, user, url, event, arguments), as the spec asks: sub_ + 16 hex. */
async function subscriptionId(caller: Membership, url: string, name: EventName, args: object): Promise<string> {
  const key = JSON.stringify([caller.organizationId, caller.userId, url, name, Object.entries(args).sort()]);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  return `sub_${[...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
