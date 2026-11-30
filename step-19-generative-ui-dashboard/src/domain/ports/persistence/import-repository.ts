import type { ImportRow, ImportStatus, RowOutcome } from "../../imports";

/** One company's imports (built for that company only). */
export interface ImportRepository {
  /** Records a new import, with the rows that couldn't be read already marked failed. */
  create(importId: string, userId: string, totalRows: number, problems: Array<{ rowNumber: number; error: string }>): Promise<void>;
  /** The import's owner and state, or null if this company has no such import. */
  find(importId: string): Promise<{ userId: string; status: ImportStatus["status"] } | null>;
  /**
   * Applies one row exactly once: creates its order and records it done, or
   * records why it failed. A row already recorded returns "already" and
   * changes nothing, so a redelivered message is harmless.
   */
  applyRow(importId: string, row: ImportRow): Promise<RowOutcome>;
  markRunning(importId: string): Promise<void>;
  markRefused(importId: string, reason: string): Promise<void>;
  /** The user's most recent imports, newest first (the dashboard, step 19). */
  recentFor(userId: string, limit: number): Promise<Array<{ importId: string; status: ImportStatus["status"]; totalRows: number; createdAt: string }>>;
  /** Progress, with the first few failures; marks the import done once every row is recorded. */
  status(importId: string): Promise<ImportStatus | null>;
}
