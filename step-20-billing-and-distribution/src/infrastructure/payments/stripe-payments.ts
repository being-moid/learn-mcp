import type { PlanId } from "../../domain/billing";
import type { PaymentProvider } from "../../domain/ports/billing/billing";
import { inSpan } from "../observability/telemetry";

// Stripe, through its REST API with fetch (no SDK: the server only creates
// Checkout sessions). Test mode: use an sk_test_ key, set as a Wrangler
// secret (STRIPE_SECRET_KEY), never in code or chat. Payment happens on
// Stripe's own page; card details never reach this server or the chat.
// https://docs.stripe.com/api/checkout/sessions/create

export class StripePayments implements PaymentProvider {
  constructor(private readonly secretKey: string | undefined) {}

  get configured(): boolean {
    return typeof this.secretKey === "string" && this.secretKey.startsWith("sk_");
  }

  async createCheckoutSession(input: { priceId: string; successUrl: string; cancelUrl: string; orgId: string; planId: PlanId }): Promise<{ id: string; url: string }> {
    if (!this.configured) throw new Error("Stripe isn't configured");
    const form = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": input.priceId,
      "line_items[0][quantity]": "1",
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      // For people reading the Stripe dashboard only. The webhook never trusts
      // these: it finds the company from the session ID the server stored.
      client_reference_id: input.orgId,
      "metadata[plan]": input.planId,
    });
    const response = await inSpan("stripe create checkout session", { "stripe.plan": input.planId }, () =>
      fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: { authorization: `Bearer ${this.secretKey}`, "content-type": "application/x-www-form-urlencoded" },
        body: form,
      }),
    );
    const body = (await response.json()) as { id?: string; url?: string; error?: { message?: string } };
    if (!response.ok || !body.id || !body.url) throw new Error(`Stripe refused the Checkout session: ${body.error?.message ?? response.status}`);
    return { id: body.id, url: body.url };
  }
}

/** Tests (PAYMENTS_FOR_TESTS=fake): sessions with made-up IDs and a stand-in URL. */
export class FakePayments implements PaymentProvider {
  readonly configured = true;
  async createCheckoutSession(input: { planId: PlanId }): Promise<{ id: string; url: string }> {
    const id = `cs_test_${crypto.randomUUID().replace(/-/g, "")}`;
    return { id, url: `https://checkout.stripe.test/c/pay/${id}?plan=${input.planId}` };
  }
}
