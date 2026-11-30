import type { Playbook } from "../../skills";

/** One company's playbook settings (built for that company only). */
export interface PlaybookRepository {
  /** The stored playbook, or null if the company hasn't written one. */
  get(): Promise<Playbook | null>;
  /** Saves the whole playbook (bumping its version) and returns what was stored. */
  save(playbook: Pick<Playbook, "salesTargets" | "productTerms" | "signOffSteps">, userId: string): Promise<Playbook>;
}
