// Checks a Stripe webhook's signature (step 20), as Stripe documents it:
// the Stripe-Signature header is "t=<unix seconds>,v1=<hex HMAC-SHA256>",
// signed over "<t>.<raw body>" with the endpoint's whsec_ secret. Only a
// request Stripe signed, within five minutes, is believed; everything else
// is refused before the body is even parsed.
// https://docs.stripe.com/webhooks#verify-manually

const encoder = new TextEncoder();

async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type SignatureCheck = { ok: true } | { ok: false; reason: string };

export async function verifyStripeSignature(rawBody: string, header: string | null, secret: string, nowSeconds = Math.floor(Date.now() / 1000), toleranceSeconds = 300): Promise<SignatureCheck> {
  if (!header) return { ok: false, reason: "no Stripe-Signature header" };
  const parts = header.split(",").map((p) => p.trim().split("=") as [string, string]);
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isInteger(t) || signatures.length === 0) return { ok: false, reason: "malformed Stripe-Signature header" };
  if (Math.abs(nowSeconds - t) > toleranceSeconds) return { ok: false, reason: "timestamp outside the tolerance" };
  const expected = await hmacHex(secret, `${t}.${rawBody}`);
  return signatures.some((s) => equal(s, expected)) ? { ok: true } : { ok: false, reason: "signature doesn't match" };
}

/** Signs a payload the way Stripe does (tests, and `stripe trigger`-like local checks). */
export async function signStripePayload(rawBody: string, secret: string, t = Math.floor(Date.now() / 1000)): Promise<string> {
  return `t=${t},v1=${await hmacHex(secret, `${t}.${rawBody}`)}`;
}
