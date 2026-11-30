import type { ImportRepository } from "../../../domain/ports/persistence/import-repository";
import type { ImportRow, ImportStatus, RowOutcome } from "../../../domain/imports";

// Stands in for imports and import_rows in the Workers-runtime tests
// (DATABASE_FOR_TESTS=memory), with the same once-per-row rule: a row
// already recorded is "already". Customers and products are the fixed
// stand-in catalogue's. Test-only: it keeps rows in memory, keyed by company.

const CUSTOMERS = ["corner market", "bluebonnet grocers", "old town grocer"];
const PRODUCTS = ["olive oil 1l", "kettle chips 150g"];

interface Stored {
  userId: string;
  status: ImportStatus["status"];
  totalRows: number;
  refusedReason: string | null;
  rows: Map<number, { status: "done" | "failed"; error?: string; orderNumber?: string }>;
  createdAt: string;
}
const imports = new Map<string, Stored>(); // "org/import"
let nextOrder = 1000;

export class MemoryImportRepository implements ImportRepository {
  constructor(private readonly organizationId: string) {}

  private key(importId: string) {
    return `${this.organizationId}/${importId}`;
  }

  async create(importId: string, userId: string, totalRows: number, problems: Array<{ rowNumber: number; error: string }>): Promise<void> {
    imports.set(this.key(importId), {
      userId,
      status: "queued",
      totalRows,
      refusedReason: null,
      rows: new Map(problems.map((p) => [p.rowNumber, { status: "failed", error: p.error }])),
      createdAt: new Date().toISOString(),
    });
  }

  async recentFor(userId: string, limit: number) {
    // Insertion order is creation order; newest first.
    return [...imports.entries()]
      .filter(([key, imp]) => key.startsWith(`${this.organizationId}/`) && imp.userId === userId)
      .reverse()
      .slice(0, limit)
      .map(([key, imp]) => ({ importId: key.slice(this.organizationId.length + 1), status: imp.status, totalRows: imp.totalRows, createdAt: imp.createdAt }));
  }

  async find(importId: string) {
    const imp = imports.get(this.key(importId));
    return imp ? { userId: imp.userId, status: imp.status } : null;
  }

  async applyRow(importId: string, row: ImportRow): Promise<RowOutcome> {
    const imp = imports.get(this.key(importId));
    if (!imp) throw new Error("no such import");
    if (imp.rows.has(row.rowNumber)) return { kind: "already" };
    if (!CUSTOMERS.includes(row.customer.toLowerCase())) {
      imp.rows.set(row.rowNumber, { status: "failed", error: `No customer named "${row.customer}" in your company` });
      return { kind: "failed", error: `No customer named "${row.customer}" in your company` };
    }
    if (!PRODUCTS.includes(row.product.toLowerCase())) {
      imp.rows.set(row.rowNumber, { status: "failed", error: `No product named "${row.product}" in your company` });
      return { kind: "failed", error: `No product named "${row.product}" in your company` };
    }
    const orderNumber = `SO-${++nextOrder}`;
    imp.rows.set(row.rowNumber, { status: "done", orderNumber });
    return { kind: "done", orderNumber };
  }

  async markRunning(importId: string): Promise<void> {
    const imp = imports.get(this.key(importId));
    if (imp?.status === "queued") imp.status = "running";
  }

  async markRefused(importId: string, reason: string): Promise<void> {
    const imp = imports.get(this.key(importId));
    if (imp && imp.status !== "done") Object.assign(imp, { status: "refused", refusedReason: reason });
  }

  async status(importId: string): Promise<ImportStatus | null> {
    const imp = imports.get(this.key(importId));
    if (!imp) return null;
    const rows = [...imp.rows.entries()];
    const done = rows.filter(([, r]) => r.status === "done").length;
    const failed = rows.filter(([, r]) => r.status === "failed").length;
    if (imp.status !== "refused" && done + failed >= imp.totalRows) imp.status = "done";
    return {
      importId,
      status: imp.status,
      totalRows: imp.totalRows,
      doneRows: done,
      failedRows: failed,
      refusedReason: imp.refusedReason,
      failures: rows.filter(([, r]) => r.status === "failed").sort(([a], [b]) => a - b).slice(0, 5).map(([rowNumber, r]) => ({ rowNumber, error: r.error ?? "" })),
    };
  }
}
