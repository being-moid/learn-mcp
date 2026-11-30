import { ReportView, type ReportSummary } from "./lib";
import { Status, useTool } from "./shared";

// Report (step 19): get_report_status' result. A finished report is shown
// with the library's ReportView; one still running shows its step, and one
// waiting for approval says who can approve it.

interface Report {
  reportId: string;
  year: number;
  status: "running" | "awaiting_approval" | "published" | "refused";
  currentStep: string;
  summary: ReportSummary | null;
  approvedBy: string | null;
  refusedReason: string | null;
}

function Report() {
  const { data, error } = useTool<Report>("Report");
  if (!data) return <Status error={error} waiting="Loading the report…" />;
  if (data.status === "refused") return <p role="alert" className="error">Report {data.reportId} was stopped: {data.refusedReason}</p>;
  if (data.status === "running" || !data.summary) {
    return (
      <p aria-live="polite">
        <strong>Report {data.reportId}</strong> ({data.year}): {data.currentStep}… Ask again in a moment.
      </p>
    );
  }
  return (
    <ReportView
      title={`Sales report ${data.year} (${data.reportId})`}
      summary={data.summary}
      footer={data.status === "published" ? "Published." : "Waiting for an Owner or Admin to approve it (approve_report)."}
    />
  );
}

export default Report;
