// Confirmations for destructive tools (step 16). Before a tool that deletes,
// overwrites or takes away access runs, the user confirms, and the server
// refuses a confirmation it didn't make, or one that was changed, has
// expired, or belongs to another company, user, tool or set of arguments.
//
// A confirmation is sealed: the payload (company, user, tool, a hash of the
// arguments, the word to type, an expiry) plus an HMAC over it, made with a
// key only the server holds. It travels through the client (as the MCP
// requestState, or as a confirmation token in the two-call fallback) and is
// attacker-controlled on the way back, which is why every field is checked.

export const CONFIRMATION_TTL_MS = 10 * 60 * 1000;

export interface ConfirmationPayload {
  /** Company. */
  o: string;
  /** User. */
  u: string;
  /** Tool. */
  t: string;
  /** SHA-256 of the canonical arguments (confirmation fields excluded). */
  h: string;
  /** What the user must type (elicitation), or "" for the two-call fallback. */
  p: string;
  /** Expiry, ms since the epoch. */
  e: number;
}

export type ConfirmationCheck = { ok: true; payload: ConfirmationPayload } | { ok: false; reason: string };

export interface ConfirmationSealer {
  seal(payload: ConfirmationPayload): Promise<string>;
  /** Checks the seal and that every field matches what this call expects. */
  verify(token: string, expected: Omit<ConfirmationPayload, "e" | "p">, now?: number): Promise<ConfirmationCheck>;
  /**
   * Checks the seal and the expiry only, and returns what it holds (step 20's
   * upgrade links, opened in a browser with no MCP call to compare against).
   * The caller must still check every field it relies on.
   */
  open(token: string, now?: number): Promise<ConfirmationCheck>;
}

/** The arguments as one canonical string: keys sorted, confirmation fields left out. */
export function canonicalArguments(args: Record<string, unknown>): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sort(x)])) : v;
  const { confirmation: _c, ...rest } = args;
  return JSON.stringify(sort(rest));
}

export async function sha256Hex(text: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
}
