// A purchase-order draft (step 21's first extra, as step 11 taught): built
// over several messages while walking the shelves, kept in the user's own
// UserState Durable Object until it's submitted or cleared.

export interface DraftLine {
  /** The product's SKU. */
  sku: string;
  quantity: number;
}

export interface Draft {
  /** The supplier to order from, once the user names one. */
  supplier: string | null;
  lines: DraftLine[];
  /** When it last changed (ISO), or null when there's no draft. */
  updatedAt: string | null;
}

export const EMPTY_DRAFT: Draft = { supplier: null, lines: [], updatedAt: null };

export const DRAFT_LIMITS = { lines: 30, quantity: 100000 } as const;

/** At most this many write-tool calls per user per minute. */
export const RATE_LIMIT = { calls: 20, windowMs: 60_000 } as const;
/** And this many calls of any tool (step 16): a backstop against a runaway client. */
export const READ_RATE_LIMIT = { calls: 120, windowMs: 60_000 } as const;
export type RateKind = "read" | "write";

/** A draft untouched this long is cleared by the object's alarm. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export type RateDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };
