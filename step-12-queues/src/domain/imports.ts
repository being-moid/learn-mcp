import type { TenantEnvelope } from "./tenant";

// Bulk order imports (step 12). Each CSV row becomes one single-line order.
// The rows travel in batches on a queue, each message wrapped in the tenant
// envelope, and the consumer records every row as done or failed.

export const IMPORT_LIMITS = { rows: 1000, characters: 100_000, batch: 50 } as const;
export const CSV_HEADER = ["customer", "product", "quantity"] as const;
export const CSV_OPTIONAL = ["order_date"] as const;

export interface ImportRow {
  /** 1 is the first row after the header, as a person counts them in the file. */
  rowNumber: number;
  customer: string;
  product: string;
  quantity: number;
  orderDate?: string;
}

/** A queue message: whose work it is, which import, and up to 50 rows. */
export interface ImportMessage {
  envelope: TenantEnvelope;
  importId: string;
  rows: ImportRow[];
}

export interface ImportStatus {
  importId: string;
  status: "queued" | "running" | "done" | "refused";
  totalRows: number;
  doneRows: number;
  failedRows: number;
  refusedReason: string | null;
  /** The first few failures; the rest are counted, not listed, to keep the answer small. */
  failures: Array<{ rowNumber: number; error: string }>;
}

export type RowOutcome = { kind: "done"; orderNumber: string } | { kind: "failed"; error: string } | { kind: "already" };

/** A short, unguessable import ID: imp_ and 20 lowercase letters or digits. */
export function newImportId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return `imp_${[...bytes].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("")}`;
}

/** Splits a CSV line into fields, honouring double quotes ("a, b" and "" for a quote). */
function fields(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(field);
      field = "";
    } else field += c;
  }
  out.push(field);
  return out.map((f) => f.trim());
}

/**
 * Reads the CSV: checks size and header, and turns each line into a row.
 * Rows that can't even be read (wrong number of columns, a quantity that
 * isn't a whole number) are reported here with their row number; whether a
 * customer or product exists is checked later, by the consumer.
 */
export function parseOrdersCsv(text: string): { rows: ImportRow[]; problems: Array<{ rowNumber: number; error: string }> } {
  if (text.length > IMPORT_LIMITS.characters) throw new RangeError(`The CSV has ${text.length} characters; the limit is ${IMPORT_LIMITS.characters.toLocaleString("en-US")}.`);
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) throw new RangeError("The CSV needs a header line and at least one row.");
  const header = fields(lines[0]).map((h) => h.toLowerCase());
  const required = CSV_HEADER as readonly string[];
  const allowed = [...CSV_HEADER, ...CSV_OPTIONAL] as readonly string[];
  if (!required.every((h) => header.includes(h)) || !header.every((h) => allowed.includes(h))) {
    throw new RangeError(`The header must be ${CSV_HEADER.join(",")} (and optionally ${CSV_OPTIONAL.join(",")}); it was "${lines[0].slice(0, 80)}".`);
  }
  if (lines.length - 1 > IMPORT_LIMITS.rows) throw new RangeError(`The CSV has ${lines.length - 1} rows; the limit is ${IMPORT_LIMITS.rows}.`);
  const col = (name: string) => header.indexOf(name);
  const rows: ImportRow[] = [];
  const problems: Array<{ rowNumber: number; error: string }> = [];
  lines.slice(1).forEach((line, i) => {
    const rowNumber = i + 1;
    const f = fields(line);
    if (f.length !== header.length) return problems.push({ rowNumber, error: `has ${f.length} columns; the header has ${header.length}` });
    const quantity = Number(f[col("quantity")]);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) return problems.push({ rowNumber, error: `quantity "${f[col("quantity")].slice(0, 20)}" isn't a whole number from 1 to 1,000` });
    const orderDate = col("order_date") >= 0 ? f[col("order_date")] : "";
    if (orderDate && !/^\d{4}-\d{2}-\d{2}$/.test(orderDate)) return problems.push({ rowNumber, error: `order_date "${orderDate.slice(0, 20)}" isn't YYYY-MM-DD` });
    const customer = f[col("customer")].slice(0, 100);
    const product = f[col("product")].slice(0, 100);
    if (!customer || !product) return problems.push({ rowNumber, error: "customer and product can't be empty" });
    rows.push({ rowNumber, customer, product, quantity, ...(orderDate ? { orderDate } : {}) });
  });
  return { rows, problems };
}
