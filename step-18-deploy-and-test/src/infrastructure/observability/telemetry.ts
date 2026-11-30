import * as workers from "cloudflare:workers";

// Structured logs and custom spans (step 17).
//
// Logs: one JSON object per line, so Workers Logs indexes every field and the
// dashboard can filter and count by them (event = "tool_call" AND
// outcome = "failed", grouped by tool). Fields are identifiers, names and
// numbers only: never arguments, results, secrets, tokens, emails or row
// values. Events in use (OBSERVABILITY.md lists them):
//   tool_call      every MCP tool call: tool, org, user, outcome, errorType, durationMs
//   tool_error     the internal cause of a failed call (Postgres code, message)
//   import_queue   import consumer: a message dropped, retried or refused
//   events_queue   events consumer: a message dropped or retried
//   outbox_relay   the relay's work after a POST (or its failure)
//
// Spans: Workers traces record every fetch, binding call and subrequest on
// their own. Custom spans name our own units of work (one tool call, one
// Neon transaction, one queue send, one Workflow call) and carry the company
// and tool as attributes, so a trace reads as "create_order > neon
// transaction > queue send". Outside a traced request (or in tests, where
// the runtime may have no tracing) work just runs.

export type LogLevel = "info" | "warn" | "error";
type Field = string | number | boolean | null | undefined;

/** Writes one structured log line. `fields` must hold no secrets or personal data. */
export function logEvent(level: LogLevel, event: string, fields: Record<string, Field>): void {
  const line = JSON.stringify({ level, event, ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

type SpanAttributes = Record<string, string | number | boolean | undefined>;

interface SpanLike {
  setAttribute(key: string, value: string | number | boolean | undefined): void;
  setStatus(status: { code: "unset" | "ok" | "error"; message?: string }): void;
}

interface TracingLike {
  enterSpan<T>(name: string, callback: (span: SpanLike) => T): T;
}

// Read through the namespace so a runtime without `tracing` (an older local
// workerd, the test pool) gets undefined instead of failing to load the module.
const tracing = (workers as unknown as { tracing?: TracingLike }).tracing;

/** Runs `work` inside a custom span named `name`, with the attributes; marks the span as an error if it throws. */
export async function inSpan<T>(name: string, attributes: SpanAttributes, work: (span?: SpanLike) => Promise<T>): Promise<T> {
  if (!tracing || typeof tracing.enterSpan !== "function") return work();
  return tracing.enterSpan(name, async (raw) => {
    // Some runtimes (the local test pool) hand back a span without every
    // method; a missing one must never break a tool call.
    const span: SpanLike = {
      setAttribute: (key, value) => void (typeof raw?.setAttribute === "function" && raw.setAttribute(key, value)),
      setStatus: (status) => void (typeof raw?.setStatus === "function" && raw.setStatus(status)),
    };
    for (const [key, value] of Object.entries(attributes)) span.setAttribute(key, value);
    try {
      return await work(span);
    } catch (err) {
      span.setStatus({ code: "error", message: err instanceof Error ? err.name : "error" });
      throw err;
    }
  });
}

/** Turns a free-form log entry into log fields: nested values become JSON text. */
export function flat(entry: Record<string, unknown>): Record<string, Field> {
  return Object.fromEntries(
    Object.entries(entry).map(([k, v]) => [k, v === null || v === undefined || typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? (v as Field) : JSON.stringify(v)]),
  );
}
