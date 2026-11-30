import { KpiCards as Cards, type Kpi } from "./lib";
import { Status, useTool } from "./shared";

// KpiCards (step 19): get_sales_kpis' headline numbers for one month, each
// with its change against the month before.

function KpiCards() {
  const { data, error } = useTool<{ monthLabel: string; kpis: Kpi[]; note?: string }>("KpiCards");
  if (!data) return <Status error={error} waiting="Loading the figures…" />;
  return (
    <div>
      <h2>{data.monthLabel}</h2>
      <Cards kpis={data.kpis} />
      {data.note && <p className="muted">{data.note}</p>}
    </div>
  );
}

export default KpiCards;
