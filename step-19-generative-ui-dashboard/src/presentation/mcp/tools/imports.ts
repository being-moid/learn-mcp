import { z } from "zod";
import { IMPORT_LIMITS } from "../../../domain/imports";
import { defineTool } from "../tool-kit";

// Bulk order imports (step 12): the tool queues the work and answers at
// once with an import ID; the Worker's queue consumer does the writing.

const bulkImportOrdersTool = defineTool({
  name: "bulk_import_orders",
  requires: "sales:write",
  title: "Import orders from CSV",
  description:
    `Import many orders at once from CSV text the user provides. Header: customer,product,quantity (and optionally order_date as YYYY-MM-DD); each row becomes one order for an existing customer and product of the user's company. ` +
    `Up to ${IMPORT_LIMITS.rows} rows and ${IMPORT_LIMITS.characters.toLocaleString("en-US")} characters. It returns an import ID straight away while the rows are processed in the background: ` +
    "tell the user it has started, and check progress with get_import_status. Confirm with the user before importing: every valid row records an order.",
  input: z.object({
    csv: z.string().min(10).max(IMPORT_LIMITS.characters).describe("The CSV, header line first."),
  }),
  output: z.object({ importId: z.string(), totalRows: z.number(), queuedRows: z.number(), unreadableRows: z.number() }),
  hints: { readOnly: false, destructive: false, idempotent: false },
  onFailure: "Tell the user the import didn't start; nothing was imported.",
  run: async ({ csv }, _ctx, { imports }) => {
    const started = await imports.start(csv);
    const unreadable = started.unreadableRows ? ` ${started.unreadableRows} row(s) couldn't be read and are already marked failed.` : "";
    return {
      content: [{ type: "text", text: `Import ${started.importId} started: ${started.queuedRows} of ${started.totalRows} row(s) queued.${unreadable} Check it with get_import_status.` }],
      structuredContent: started,
    };
  },
});

const getImportStatusTool = defineTool({
  name: "get_import_status",
  requires: "sales:read",
  title: "Check an import",
  description:
    "Report how a bulk import the user started is going: rows done, rows failed (with the first few reasons), and whether it's finished or was refused. " +
    "If it isn't finished, tell the user and offer to check again shortly rather than calling it over and over.",
  input: z.object({ import_id: z.string().trim().max(40).describe("The import ID bulk_import_orders returned, e.g. imp_abc123...") }),
  output: z.object({
    importId: z.string(),
    status: z.enum(["queued", "running", "done", "refused"]),
    totalRows: z.number(),
    doneRows: z.number(),
    failedRows: z.number(),
    refusedReason: z.string().nullable(),
    failures: z.array(z.object({ rowNumber: z.number(), error: z.string() })),
  }),
  widget: "records-table",
  hints: { readOnly: true, destructive: false, idempotent: true },
  // Failure reasons quote the CSV's own text (customer and product names).
  records: true,
  run: async ({ import_id }, _ctx, { imports }) => {
    const s = await imports.status(import_id);
    const failures = s.failures.map((f) => `- row ${f.rowNumber}: ${f.error}`).join("\n");
    const more = s.failedRows > s.failures.length ? `\n(and ${s.failedRows - s.failures.length} more failed row(s))` : "";
    const text =
      `Import ${s.importId}: ${s.status}. ${s.doneRows} done, ${s.failedRows} failed, of ${s.totalRows}.` +
      (s.refusedReason ? ` Refused: ${s.refusedReason}` : "") +
      (failures ? `\nFailed rows:\n${failures}${more}` : "");
    return { content: [{ type: "text", text }], structuredContent: s };
  },
});

export const importTools = [bulkImportOrdersTool, getImportStatusTool];
