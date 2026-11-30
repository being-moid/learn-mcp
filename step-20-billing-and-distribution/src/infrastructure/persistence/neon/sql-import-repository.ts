import { GuardrailError, NotFoundError } from "../../../domain/errors";
import type { ImportRepository } from "../../../domain/ports/persistence/import-repository";
import type { ImportRow, ImportStatus, RowOutcome } from "../../../domain/imports";
import { insertOrder } from "./sql-sales-repository";
import type { TenantDatabase } from "./tenant-database";

// imports and import_rows (Neon migration 0013), in the company's own
// database as the router picks it, through forTenant under row-level security.
//
// Each row is applied in ONE transaction:
//   1. claim the row: insert (import, row number) into import_rows; if it's
//      already there, a previous delivery did it, so stop ("already");
//   2. create the order (SAVEPOINT, so a bad row can be undone alone);
//   3. record the row as done with its order number, or failed with why.
// A crash anywhere rolls back all three, and the redelivered message tries
// the row again. So a retried message never creates a second order.

const SHOWN_FAILURES = 5;

export class SqlImportRepository implements ImportRepository {
  constructor(
    private readonly db: TenantDatabase,
    private readonly organizationId: string,
  ) {}

  create(importId: string, userId: string, totalRows: number, problems: Array<{ rowNumber: number; error: string }>): Promise<void> {
    return this.db.forTenant(this.organizationId, async (query) => {
      await query(`INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, $3, $4)`, [this.organizationId, importId, userId, totalRows]);
      if (problems.length) {
        await query(
          `INSERT INTO import_rows (org_id, import_id, row_number, status, error)
           SELECT $1, $2, p.row_number, 'failed', p.error FROM unnest($3::integer[], $4::text[]) AS p(row_number, error)`,
          [this.organizationId, importId, problems.map((p) => p.rowNumber), problems.map((p) => p.error.slice(0, 300))],
        );
      }
    });
  }

  find(importId: string): Promise<{ userId: string; status: ImportStatus["status"] } | null> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const [row] = await query(`SELECT user_id, status FROM imports WHERE org_id = $1 AND import_id = $2`, [this.organizationId, importId]);
      return row ? { userId: String(row.user_id), status: row.status as ImportStatus["status"] } : null;
    });
  }

  recentFor(userId: string, limit: number): Promise<Array<{ importId: string; status: ImportStatus["status"]; totalRows: number; createdAt: string }>> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const rows = await query(
        `SELECT import_id, status, total_rows, created_at FROM imports WHERE org_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT $3`,
        [this.organizationId, userId, limit],
      );
      return rows.map((r) => ({ importId: String(r.import_id), status: r.status as ImportStatus["status"], totalRows: Number(r.total_rows), createdAt: new Date(r.created_at as string).toISOString() }));
    });
  }

  applyRow(importId: string, row: ImportRow): Promise<RowOutcome> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const claimed = await query(
        `INSERT INTO import_rows (org_id, import_id, row_number, status) VALUES ($1, $2, $3, 'failed')
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING RETURNING row_number`,
        [this.organizationId, importId, row.rowNumber],
      );
      if (claimed.length === 0) return { kind: "already" };
      await query("SAVEPOINT import_row", []);
      try {
        const created = await insertOrder(query, this.organizationId, {
          customer: row.customer,
          orderDate: row.orderDate ?? new Date().toISOString().slice(0, 10),
          lines: [{ product: row.product, quantity: row.quantity }],
        });
        await query("RELEASE SAVEPOINT import_row", []);
        await query(`UPDATE import_rows SET status = 'done', order_number = $4 WHERE org_id = $1 AND import_id = $2 AND row_number = $3`, [
          this.organizationId,
          importId,
          row.rowNumber,
          created.orderNumber,
        ]);
        return { kind: "done", orderNumber: created.orderNumber };
      } catch (err) {
        // The row's own fault (unknown customer or product, a value a
        // constraint refuses): record it and move on. Anything else (the
        // database unreachable) is thrown, rolling back the whole row, so the
        // message is retried.
        const dataError = err instanceof NotFoundError || err instanceof GuardrailError || /^2[23]/.test(String((err as { code?: string }).code ?? ""));
        if (!dataError) throw err;
        await query("ROLLBACK TO SAVEPOINT import_row", []);
        const error = err instanceof Error && !(err as { code?: string }).code ? err.message.split(". ")[0] : "a value the database refused";
        await query(`UPDATE import_rows SET error = $4 WHERE org_id = $1 AND import_id = $2 AND row_number = $3`, [this.organizationId, importId, row.rowNumber, error.slice(0, 300)]);
        return { kind: "failed", error };
      }
    });
  }

  markRunning(importId: string): Promise<void> {
    return this.db.forTenant(this.organizationId, async (query) => {
      await query(`UPDATE imports SET status = 'running', updated_at = now() WHERE org_id = $1 AND import_id = $2 AND status = 'queued'`, [this.organizationId, importId]);
    });
  }

  markRefused(importId: string, reason: string): Promise<void> {
    return this.db.forTenant(this.organizationId, async (query) => {
      await query(`UPDATE imports SET status = 'refused', refused_reason = $3, updated_at = now() WHERE org_id = $1 AND import_id = $2 AND status <> 'done'`, [
        this.organizationId,
        importId,
        reason.slice(0, 300),
      ]);
    });
  }

  status(importId: string): Promise<ImportStatus | null> {
    return this.db.forTenant(this.organizationId, async (query) => {
      const [imp] = await query(
        `SELECT i.status, i.total_rows, i.refused_reason,
                count(r.*) FILTER (WHERE r.status = 'done') AS done, count(r.*) FILTER (WHERE r.status = 'failed') AS failed
         FROM imports i LEFT JOIN import_rows r ON r.org_id = i.org_id AND r.import_id = i.import_id
         WHERE i.org_id = $1 AND i.import_id = $2
         GROUP BY i.status, i.total_rows, i.refused_reason`,
        [this.organizationId, importId],
      );
      if (!imp) return null;
      let status = imp.status as ImportStatus["status"];
      const done = Number(imp.done);
      const failed = Number(imp.failed);
      if (status !== "refused" && status !== "done" && done + failed >= Number(imp.total_rows)) {
        await query(`UPDATE imports SET status = 'done', updated_at = now() WHERE org_id = $1 AND import_id = $2`, [this.organizationId, importId]);
        status = "done";
      }
      const failures = await query(
        `SELECT row_number, error FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status = 'failed' AND error IS NOT NULL ORDER BY row_number LIMIT $3`,
        [this.organizationId, importId, SHOWN_FAILURES],
      );
      return {
        importId,
        status,
        totalRows: Number(imp.total_rows),
        doneRows: done,
        failedRows: failed,
        refusedReason: imp.refused_reason === null ? null : String(imp.refused_reason),
        failures: failures.map((f) => ({ rowNumber: Number(f.row_number), error: String(f.error) })),
      };
    });
  }
}
