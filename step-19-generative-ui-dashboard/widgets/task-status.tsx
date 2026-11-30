import { useEffect, useState } from "react";
import { ReportView, type ReportSummary } from "./lib";
import { Status, textOf, useTool } from "./shared";

// TaskStatus (step 14): follows a report started by generate_sales_report.
// The tool's result is a task handle (for apps with MCP Tasks) or a report ID
// (for the rest); either way the widget polls get_report_status through the
// host every few seconds, showing the current step, then the finished report.
// That call is checked by the server like any other, for the caller's company.

interface Report {
  reportId: string;
  status: "running" | "awaiting_approval" | "published" | "refused";
  currentStep: string;
  refusedReason: string | null;
  summary: ReportSummary | null;
}

function TaskStatus() {
  const { app, data, error } = useTool<{ reportId?: string; taskId?: string }>("TaskStatus");
  const id = data?.reportId ?? data?.taskId;
  const [report, setReport] = useState<Report | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);

  useEffect(() => {
    if (!app || !id) return;
    let stopped = false;
    const poll = async () => {
      try {
        const res = await app.callServerTool({ name: "get_report_status", arguments: { report_id: id } });
        if (res.isError) throw new Error(textOf(res.content));
        const r = res.structuredContent as unknown as Report;
        if (stopped) return;
        setReport(r);
        if (r.status === "running") setTimeout(poll, 3000);
      } catch (err) {
        if (!stopped) setPollError(err instanceof Error ? err.message : "Couldn't read the report.");
      }
    };
    void poll();
    return () => {
      stopped = true;
    };
  }, [app, id]);

  if (!id) return <Status error={error} waiting="Starting the report…" />;
  if (pollError) return <p role="alert" className="error">{pollError}</p>;
  if (!report) return <p className="muted">Report {id}: starting…</p>;
  if (report.status === "running") {
    return (
      <p aria-live="polite">
        <strong>Report {report.reportId}</strong>: {report.currentStep}…
      </p>
    );
  }
  if (report.status === "refused") return <p role="alert" className="error">Report {report.reportId} was stopped: {report.refusedReason}</p>;
  return (
    <ReportView
      title={`Report ${report.reportId}`}
      summary={report.summary!}
      footer={report.status === "published" ? "Published." : "Waiting for an Owner or Admin to approve it."}
    />
  );
}

export default TaskStatus;
