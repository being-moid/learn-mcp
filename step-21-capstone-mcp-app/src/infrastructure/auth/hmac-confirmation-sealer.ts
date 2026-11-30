import type { ConfirmationCheck, ConfirmationPayload, ConfirmationSealer } from "../../domain/confirmations";

// Seals confirmations with HMAC-SHA256 (step 16). The key is derived with
// HKDF from the server's auth secret (Secrets Store), under its own label,
// so it's a separate key for a separate job: rotating the auth secret
// rotates it too, and nothing else ever uses it.
//
// Token: base64url(JSON payload) "." base64url(HMAC).

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export class HmacConfirmationSealer implements ConfirmationSealer {
  private key: Promise<CryptoKey> | undefined;

  constructor(private readonly secret: () => Promise<string>) {}

  private hmacKey(): Promise<CryptoKey> {
    this.key ??= (async () => {
      const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(await this.secret()), "HKDF", false, ["deriveKey"]);
      return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("learn-mcp"), info: new TextEncoder().encode("mcp-tool-confirmations-v1") },
        base,
        { name: "HMAC", hash: "SHA-256", length: 256 },
        false,
        ["sign", "verify"],
      );
    })();
    return this.key;
  }

  async seal(payload: ConfirmationPayload): Promise<string> {
    const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await this.hmacKey(), new TextEncoder().encode(body)));
    return `${body}.${b64url(mac)}`;
  }

  async verify(token: string, expected: Omit<ConfirmationPayload, "e" | "p">, now = Date.now()): Promise<ConfirmationCheck> {
    const opened = await this.open(token, now);
    if (!opened.ok) return opened;
    const { payload } = opened;
    if (payload.o !== expected.o || payload.u !== expected.u) return { ok: false, reason: "That confirmation belongs to someone else." };
    if (payload.t !== expected.t || payload.h !== expected.h) return { ok: false, reason: "That confirmation was for a different action. Ask again." };
    return { ok: true, payload };
  }

  async open(token: string, now = Date.now()): Promise<ConfirmationCheck> {
    const [body, mac, extra] = token.split(".");
    if (!body || !mac || extra !== undefined) return { ok: false, reason: "That confirmation isn't one this server gave." };
    let valid = false;
    try {
      valid = await crypto.subtle.verify("HMAC", await this.hmacKey(), fromB64url(mac), new TextEncoder().encode(body));
    } catch {
      valid = false;
    }
    if (!valid) return { ok: false, reason: "That confirmation isn't one this server gave, or it was changed." };
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(body))) as ConfirmationPayload;
    if (payload.e < now) return { ok: false, reason: "That confirmation has expired. Ask again." };
    return { ok: true, payload };
  }
}
