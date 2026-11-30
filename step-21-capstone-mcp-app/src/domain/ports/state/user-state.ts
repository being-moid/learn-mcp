import type { Draft, DraftLine, RateDecision, RateKind } from "../../drafts";

/** One user's state in one company: their purchase-order draft and their rate limit. */
export interface UserStateStore {
  draft(): Promise<Draft>;
  /** Adds a line (a product already on the draft gets its quantity added); sets the supplier if given. */
  addToDraft(line: DraftLine, supplier?: string): Promise<Draft>;
  /** Sets a line's quantity; 0 removes it. */
  setLine(sku: string, quantity: number): Promise<Draft>;
  clearDraft(): Promise<void>;
  /** Counts one write-tool call; refuses it, with how long to wait, past the limit. */
  takeRateToken(kind?: RateKind): Promise<RateDecision>;
}
