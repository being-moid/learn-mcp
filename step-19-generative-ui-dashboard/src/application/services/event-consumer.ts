import { can } from "../../domain/entities/membership";
import { occurrencesFor, type EventMessage, type EventName } from "../../domain/events";
import type { EventRepository } from "../../domain/ports/persistence/event-repository";
import type { MembershipReader } from "../../domain/ports/persistence/membership-reader";
import type { WebhookStore } from "../../domain/ports/state/webhook-store";
import { parseTenantEnvelope } from "../../domain/tenant";
import type { QueueMessage } from "./import-consumer";

// The events queue consumer (step 15). create_order publishes and returns at
// once; here, later, each event is:
//   1. read with its tenant envelope (a malformed one is dropped);
//   2. logged in the company's event log (once, however often it arrives);
//   3. handed to every webhook subscriber IN THAT COMPANY: the subscriber
//      index is read through the company's repository, so another company's
//      subscribers are never even seen. Each subscriber's membership is
//      re-checked first; someone removed gets a "terminated" notice instead.
// A failed POST retries the message; subscribers that already got the event
// skip it (their UserState remembers), so a retry only reaches the ones that missed it.

export interface EventConsumerDependencies {
  repositoryFor(organizationId: string): Promise<EventRepository>;
  memberships: MembershipReader;
  webhooksFor(orgId: string, userId: string): WebhookStore;
  log?: (entry: Record<string, unknown>) => void;
}

const DELIVERED_EVENTS: EventName[] = ["order.created", "sales.threshold_reached"];

export class EventConsumer {
  constructor(private readonly deps: EventConsumerDependencies) {}

  async process(messages: readonly QueueMessage[]): Promise<void> {
    for (const message of messages) {
      let envelope;
      const body = message.body as Partial<EventMessage>;
      try {
        envelope = parseTenantEnvelope(body?.envelope);
        if (body.name !== "order.created" || typeof body.eventId !== "string" || !body.data) throw new Error("not an event");
      } catch {
        this.deps.log?.({ events: "dropped malformed message" });
        message.ack();
        continue;
      }
      try {
        const events = await this.deps.repositoryFor(envelope.orgId);
        const logged = await events.record(body as EventMessage);
        let failed = false;
        for (const name of DELIVERED_EVENTS) {
          for (const { userId, subscriptionId } of await events.subscribers(name)) {
            const store = this.deps.webhooksFor(envelope.orgId, userId);
            const member = await this.deps.memberships.find(userId, envelope.orgId);
            if (!member || !can(member, "sales:read")) {
              await store.terminateWebhook(subscriptionId, "You no longer have access to this company's events.");
              await events.removeSubscriber(userId, subscriptionId);
              continue;
            }
            const stored = await store.webhook(subscriptionId);
            if (!stored) {
              await events.removeSubscriber(userId, subscriptionId);
              continue;
            }
            for (const occurrence of occurrencesFor(name, stored.sub.arguments, logged)) {
              const outcome = await store.deliver(subscriptionId, { ...occurrence, cursor: `seq:${logged.seq}` });
              if (outcome === "failed") failed = true;
              if (outcome === "expired" || outcome === "missing") await events.removeSubscriber(userId, subscriptionId);
            }
          }
        }
        if (failed) message.retry();
        else message.ack();
      } catch (err) {
        this.deps.log?.({ events: "retry", error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
        message.retry();
      }
    }
  }
}
