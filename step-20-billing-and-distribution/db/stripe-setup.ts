// Sets up Stripe (TEST MODE ONLY) for this step's server, in one run:
//
//   1. the Pro and Team products and monthly prices (found by lookup key, so
//      a second run reuses them);
//   2. their price IDs in Neon's plans table, on the branch you name;
//   3. the webhook endpoint (https://<worker>/stripe/webhook) for the three
//      events the server handles, and its signing secret, handed straight to
//      `wrangler secret put STRIPE_WEBHOOK_SECRET`;
//   4. your secret key, handed to `wrangler secret put STRIPE_SECRET_KEY`.
//
// Run it yourself, with your Stripe test key in the environment for this one
// command (it's never printed, written to a file or sent anywhere but Stripe
// and Wrangler):
//
//   read -s STRIPE_SECRET_KEY && export STRIPE_SECRET_KEY
//   node db/stripe-setup.ts --branch step-08 --worker https://learn-mcp-step-20.<sub>.workers.dev
//   unset STRIPE_SECRET_KEY
//
// Plain TypeScript run directly by Node (type stripping).

import { execFileSync } from "node:child_process";
import { DEFAULT_PLANS } from "../src/domain/billing.ts";
import { connectToBranch, fail, parseArgs } from "./lib/neon-branch.ts";

const key = process.env.STRIPE_SECRET_KEY ?? "";
if (!key.startsWith("sk_test_")) fail("Set STRIPE_SECRET_KEY to a Stripe TEST key (sk_test_...). This script refuses live keys.");
const { flags } = parseArgs(process.argv.slice(2));
const branch = flags.get("branch");
const worker = (flags.get("worker") ?? "").replace(/\/+$/, "");
if (!branch || !/^https:\/\/[a-z0-9.-]+$/.test(worker)) fail("Usage: node db/stripe-setup.ts --branch step-08 --worker https://learn-mcp-step-20.<sub>.workers.dev");

async function stripe<T>(method: "GET" | "POST", path: string, form?: Record<string, string>): Promise<T> {
  const response = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded" },
    body: form ? new URLSearchParams(form) : undefined,
  });
  const body = (await response.json()) as T & { error?: { message?: string } };
  if (!response.ok) fail(`Stripe refused ${method} ${path}: ${body.error?.message ?? response.status}`);
  return body;
}

function wranglerSecret(name: string, value: string) {
  execFileSync("npx", ["--no-install", "wrangler", "secret", "put", name], { input: value, stdio: ["pipe", "ignore", "inherit"] });
  console.log(`${name}: set as a Wrangler secret on the Worker.`);
}

// 1. Products and prices.
const priceIds = new Map<string, string>();
for (const plan of DEFAULT_PLANS.filter((p) => p.priceUsdCents > 0)) {
  const lookup = `stockroom_${plan.id}_monthly`;
  const found = await stripe<{ data: Array<{ id: string }> }>("GET", `/prices?lookup_keys[]=${lookup}&active=true`);
  let priceId = found.data[0]?.id;
  if (!priceId) {
    const product = await stripe<{ id: string }>("POST", "/products", { name: `Stockroom ${plan.name}`, description: `${plan.limits.tool_calls} tool calls, ${plan.limits.reports} reports and ${plan.limits.import_rows} imported rows a month` });
    const price = await stripe<{ id: string }>("POST", "/prices", {
      product: product.id,
      currency: "usd",
      unit_amount: String(plan.priceUsdCents),
      "recurring[interval]": "month",
      lookup_key: lookup,
    });
    priceId = price.id;
    console.log(`${plan.name}: created product and price ${priceId}`);
  } else console.log(`${plan.name}: reusing price ${priceId}`);
  priceIds.set(plan.id, priceId);
}

// 2. Price IDs in Neon.
const client = await connectToBranch(branch);
try {
  for (const [planId, priceId] of priceIds) await client.query("UPDATE plans SET stripe_price_id = $1 WHERE plan_id = $2", [priceId, planId]);
  console.log(`Neon ${branch}: plans.stripe_price_id set for ${[...priceIds.keys()].join(", ")}.`);
} finally {
  await client.end();
}

// 3. The webhook endpoint and its signing secret (Stripe shows the secret only when it's created).
const url = `${worker}/stripe/webhook`;
const endpoints = await stripe<{ data: Array<{ id: string; url: string }> }>("GET", "/webhook_endpoints?limit=100");
if (endpoints.data.some((e) => e.url === url)) {
  console.log(`Webhook endpoint for ${url} already exists. To set its secret again, roll it in the Stripe dashboard (Developers > Webhooks) and run: npx wrangler secret put STRIPE_WEBHOOK_SECRET`);
} else {
  const created = await stripe<{ id: string; secret: string }>("POST", "/webhook_endpoints", {
    url,
    "enabled_events[0]": "checkout.session.completed",
    "enabled_events[1]": "customer.subscription.updated",
    "enabled_events[2]": "customer.subscription.deleted",
    description: "Stockroom (learn-mcp step 20)",
  });
  console.log(`Webhook endpoint created (${created.id}).`);
  wranglerSecret("STRIPE_WEBHOOK_SECRET", created.secret);
}

// 4. The secret key for creating Checkout sessions.
wranglerSecret("STRIPE_SECRET_KEY", key);
console.log("Done. get_my_plan should now offer upgrades; pay with Stripe's test card 4242 4242 4242 4242 on the checkout page.");
