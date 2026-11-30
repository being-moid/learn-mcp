import { can, type Membership } from "../../domain/entities/membership";
import { ForbiddenError, GuardrailError, NotFoundError } from "../../domain/errors";
import { IMPORT_LIMITS, newImportId, parseOrdersCsv, type ImportMessage, type ImportStatus } from "../../domain/imports";
import type { ImportRepository } from "../../domain/ports/persistence/import-repository";
import type { ImportQueue } from "../../domain/ports/queues/import-queue";
import { tenantEnvelope, type TenantContext } from "../../domain/tenant";

// Starting a bulk import and reporting on it (step 12), for the caller.
// Starting does the quick part (read the CSV, record the import, queue the
// rows in batches of 50, each wrapped in the tenant envelope) and answers
// straight away with the import ID; the queue consumer does the slow part.

export interface StartedImport {
  importId: string;
  totalRows: number;
  queuedRows: number;
  /** Rows that couldn't be read, already recorded as failed. */
  unreadableRows: number;
}

export class ImportService {
  constructor(
    private readonly imports: ImportRepository,
    private readonly queue: ImportQueue,
    private readonly tenant: TenantContext,
  ) {}

  private get caller(): Membership {
    return this.tenant.membership;
  }

  async start(csv: string): Promise<StartedImport> {
    if (!can(this.caller, "sales:write")) throw new ForbiddenError("sales:write");
    let parsed;
    try {
      parsed = parseOrdersCsv(csv);
    } catch (err) {
      if (err instanceof RangeError) throw new GuardrailError(err.message);
      throw err;
    }
    const importId = newImportId();
    const totalRows = parsed.rows.length + parsed.problems.length;
    await this.imports.create(importId, this.caller.userId, totalRows, parsed.problems);
    const messages: ImportMessage[] = [];
    for (let i = 0; i < parsed.rows.length; i += IMPORT_LIMITS.batch) {
      messages.push({ envelope: tenantEnvelope(this.tenant), importId, rows: parsed.rows.slice(i, i + IMPORT_LIMITS.batch) });
    }
    if (messages.length) await this.queue.sendBatch(messages);
    return { importId, totalRows, queuedRows: parsed.rows.length, unreadableRows: parsed.problems.length };
  }

  /** The caller's own most recent imports, newest first (the dashboard, step 19). */
  async recent(limit = 3) {
    if (!can(this.caller, "sales:read")) throw new ForbiddenError("sales:read");
    return this.imports.recentFor(this.caller.userId, limit);
  }

  /** The caller's own import only; anyone else's reads exactly like one that doesn't exist. */
  async status(importId: string): Promise<ImportStatus> {
    if (!can(this.caller, "sales:read")) throw new ForbiddenError("sales:read");
    const notFound = () => new NotFoundError(`No import ${importId} of yours. Check the ID bulk_import_orders gave.`);
    if (!/^imp_[a-z0-9]{8,32}$/.test(importId)) throw notFound();
    const found = await this.imports.find(importId);
    if (!found || found.userId !== this.caller.userId) throw notFound();
    return (await this.imports.status(importId))!;
  }
}
