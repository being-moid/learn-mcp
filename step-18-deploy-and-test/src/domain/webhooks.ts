import type { EventArguments, EventName, EventOccurrence } from "./events";

// Webhook subscriptions (Events, step 15). The callback URL and the client's
// signing secret are kept only in the subscribing user's UserState Durable
// Object; nothing here is shared between users or companies.

export interface WebhookSubscription {
  /** Derived from (company, user, url, event, arguments): the same subscribe call gets the same ID. */
  id: string;
  name: EventName;
  arguments: EventArguments;
  url: string;
  /** "whsec_" + base64 of 24 to 64 bytes, supplied by the client (the server never makes one). */
  secret: string;
  expiresAt: string;
}

export interface DeliveryStatus {
  active: boolean;
  lastDeliveryAt: string | null;
  lastError: "connection_refused" | "timeout" | "http_4xx" | "http_5xx" | null;
  failedSince?: string;
}

export type DeliveryOutcome = "delivered" | "duplicate" | "expired" | "missing" | "failed";

export const WEBHOOK_TTL = { defaultMs: 60 * 60 * 1000, minMs: 60 * 1000, maxMs: 24 * 60 * 60 * 1000 } as const;

/**
 * The callback must be a public HTTPS address: no plain HTTP, no IP
 * literals, no localhost or internal names, no credentials in the URL. The
 * server is about to POST company events to it, so it must not be turned
 * into a way to reach private networks (SSRF).
 */
export function checkWebhookUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new RangeError("delivery.url isn't a URL");
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:") throw new RangeError("delivery.url must use https");
  if (url.username || url.password) throw new RangeError("delivery.url can't carry credentials");
  if (url.port && url.port !== "443") throw new RangeError("delivery.url must use the standard HTTPS port");
  if (/^[\d.]+$/.test(host) || host.includes(":") || host === "localhost" || /\.(localhost|local|internal|lan|home|corp)$/.test(host) || !host.includes(".")) {
    throw new RangeError("delivery.url must be a public host name");
  }
  return url.toString();
}

export function checkWebhookSecret(secret: unknown): string {
  if (typeof secret !== "string" || !secret.startsWith("whsec_")) throw new RangeError("delivery.secret must be a Standard Webhooks secret (whsec_...)");
  let bytes: number;
  try {
    bytes = atob(secret.slice(6)).length;
  } catch {
    throw new RangeError("delivery.secret isn't valid base64 after whsec_");
  }
  if (bytes < 24 || bytes > 64) throw new RangeError("delivery.secret must encode 24 to 64 random bytes");
  return secret;
}

/** Standard Webhooks signature: base64(HMAC-SHA256(secret, "<id>.<timestamp>.<body>")). */
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`)));
  return `v1,${btoa(String.fromCharCode(...mac))}`;
}

export interface WebhookDelivery {
  occurrence: EventOccurrence | { type: "terminated"; error: { code: number; message: string } };
}
