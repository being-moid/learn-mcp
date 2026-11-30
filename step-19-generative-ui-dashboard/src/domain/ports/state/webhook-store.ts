import type { EventOccurrence } from "../../events";
import type { DeliveryOutcome, DeliveryStatus, WebhookSubscription } from "../../webhooks";

/** One user's webhook subscriptions in one company (their UserState Durable Object). */
export interface WebhookStore {
  saveWebhook(sub: WebhookSubscription): Promise<DeliveryStatus>;
  removeWebhook(id: string): Promise<void>;
  webhook(id: string): Promise<{ sub: WebhookSubscription; status: DeliveryStatus } | null>;
  deliver(id: string, occurrence: EventOccurrence): Promise<DeliveryOutcome>;
  terminateWebhook(id: string, message: string): Promise<void>;
}
