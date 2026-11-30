import { ProtocolError, ProtocolErrorCode, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ReportService } from "../../../application/services/report-service";
import type { Services } from "../../../composition";
import { GuardrailError, NotFoundError } from "../../../domain/errors";
import { AWAITING_CONFIRMATION, CONFIRM_ABOVE_MONTHS, type ReportRecord } from "../../../domain/reports";

// MCP Tasks (io.modelcontextprotocol/tasks, step 14) in front of the step 13
// Workflow. A task IS a report run: the task ID is the Workflow instance ID
// (and the reports row's ID), so any copy of this stateless Worker can
// answer for it. Every method looks the task up as the caller's company
// (the repository is built for it), so another company's task ID reads
// exactly like one that doesn't exist (-32602).
//
// Report -> task status:
//   running                          working (statusMessage: the current step)
//   running, waiting for the size    input_required (an elicitation form)
//   awaiting_approval or published   completed (result: the report, as a tool result)
//   refused                          cancelled (statusMessage: why)
//   the run errored                  failed (a JSON-RPC error)

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
export const CONFIRM_KEY = "confirm-size";
const POLL_MS = 3_000;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Whether the client declared Tasks on THIS request (the spec: no task result otherwise). */
export function clientSupportsTasks(ctx: ServerContext): boolean {
  // The SDK lifts the reserved io.modelcontextprotocol/* keys of _meta into
  // the envelope; its type is open, hence the cast.
  const envelope = (ctx.mcpReq.envelope ?? {}) as Record<string, unknown>;
  const caps = envelope["io.modelcontextprotocol/clientCapabilities"] as { extensions?: Record<string, unknown> } | undefined;
  return Boolean(caps?.extensions?.[TASKS_EXTENSION]);
}

/** The report as a CallToolResult: what a completed task returns, as if the tool had answered directly. */
export function reportResult(r: ReportRecord): Record<string, unknown> {
  const s = r.summary!;
  const text =
    `Sales report ${r.reportId}: ${s.orders} orders, ${s.revenue.toFixed(2)} revenue. ` +
    `Top product ${s.topProducts[0]?.product ?? "none"}, top customer ${s.topCustomers[0]?.customer ?? "none"}. ` +
    (r.status === "published" ? "Published." : "Built; an Owner or Admin can publish it with approve_report.");
  return { content: [{ type: "text", text }], structuredContent: { reportId: r.reportId, status: r.status, summary: s } };
}

export function taskOf(r: ReportRecord & { run: { status: string; error?: string } | null }): Record<string, unknown> {
  const base = { taskId: r.reportId, createdAt: r.createdAt, lastUpdatedAt: r.updatedAt, ttlMs: TTL_MS, pollIntervalMs: POLL_MS };
  if (r.status === "awaiting_approval" || r.status === "published") {
    return { ...base, status: "completed", statusMessage: "The report is ready.", result: reportResult(r) };
  }
  if (r.status === "refused") return { ...base, status: "cancelled", statusMessage: r.refusedReason ?? "Cancelled." };
  if (r.run?.status === "errored") {
    return { ...base, status: "failed", statusMessage: "The report job failed.", error: { code: -32603, message: r.run.error ?? "The report job failed." } };
  }
  if (r.run?.status === "terminated") return { ...base, status: "cancelled", statusMessage: "Cancelled." };
  if (r.currentStep === AWAITING_CONFIRMATION) {
    return {
      ...base,
      status: "input_required",
      statusMessage: "Waiting for you to confirm the report's size.",
      inputRequests: {
        [CONFIRM_KEY]: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message: `This report covers more than ${CONFIRM_ABOVE_MONTHS} months of orders, so it takes longer and reads more data. Build it?`,
            requestedSchema: {
              type: "object",
              properties: { confirm: { type: "boolean", title: "Build the report", description: "Yes to build it, no to cancel." } },
              required: ["confirm"],
            },
          },
        },
      },
    };
  }
  return { ...base, status: "working", statusMessage: r.currentStep };
}

const TaskParams = z.looseObject({ taskId: z.string().min(1).max(64) });
// The SDK lifts inputResponses out of the params (as for any multi-round-trip
// answer) into ctx.mcpReq.inputResponses; untrusted, so checked below.
const UpdateParams = z.looseObject({ taskId: z.string().min(1).max(64) });

async function lookup<T>(run: () => Promise<T>, taskId: string): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof NotFoundError) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No task ${taskId}.`);
    // A reason the caller can act on (e.g. only the starter may answer).
    if (err instanceof GuardrailError) throw new ProtocolError(ProtocolErrorCode.InvalidParams, err.message);
    throw err;
  }
}

/** An elicitation answer: { action: "accept", content: { confirm: true } } means go ahead. */
function confirmed(response: unknown): boolean {
  const r = response as { action?: unknown; content?: { confirm?: unknown } } | null;
  return r?.action === "accept" && r.content?.confirm === true;
}

export function registerTasks(server: McpServer, services: Services): void {
  const reports: ReportService = services.reports;
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });

  server.server.setRequestHandler("tasks/get", { params: TaskParams }, async ({ taskId }) => ({
    resultType: "complete",
    ...taskOf(await lookup(() => reports.get(taskId), taskId)),
  }));

  server.server.setRequestHandler("tasks/update", { params: UpdateParams }, async ({ taskId }, ctx) => {
    const inputResponses = (ctx.mcpReq.inputResponses ?? {}) as Record<string, unknown>;
    // Keys other than the one outstanding question are ignored, as the spec says.
    if (CONFIRM_KEY in inputResponses) await lookup(() => reports.confirmSize(taskId, confirmed(inputResponses[CONFIRM_KEY])), taskId);
    else await lookup(() => reports.get(taskId), taskId); // still refuse unknown or foreign tasks
    return { resultType: "complete" };
  });

  server.server.setRequestHandler("tasks/cancel", { params: TaskParams }, async ({ taskId }) => {
    await lookup(() => reports.cancel(taskId), taskId);
    return { resultType: "complete" };
  });
}
