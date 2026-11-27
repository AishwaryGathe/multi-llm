import Link from "next/link";
import { Activity, ArrowUpRight, Boxes, Layers3, Radio, Terminal } from "lucide-react";
import { defaultWorkspaceId } from "../lib/workspaces";
import { pool } from "../lib/db";
import { providers } from "../lib/provider-config";

const number = (value) => BigInt(value ?? 0).toLocaleString("en-US");
const dayKey = (value) => new Date(value).toISOString().slice(0, 10);
const dayLabel = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const weekStart = "date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '6 days'";

function DotColumns({ values, rows, compact = false }) {
  const max = Math.max(1, ...values.map(Number));
  return (
    <div className={compact ? "dot-chart dot-chart-small" : "dot-chart"} aria-hidden="true">
      {values.map((value, index) => {
        const filled = Math.ceil(Number(value) / max * rows);
        return <div className="dot-stack" key={index}>
          {Array.from({ length: rows }, (_, row) => <i key={row} data-filled={row >= rows - filled || undefined} />)}
        </div>;
      })}
    </div>
  );
}

export default async function Usage({ projectId = null }) {
  const args = [projectId, defaultWorkspaceId];
  const [summary, days, distribution] = await Promise.all([
    pool.query(
      `SELECT count(*) calls, sum(input_tokens) input, sum(output_tokens) output,
       bool_or(estimated AND input_tokens IS NOT NULL) estimated, count(*) FILTER(WHERE status>=400) errors
       FROM calls WHERE workspace_id=$2 AND ($1::uuid IS NULL OR project_id=$1)`, args,
    ),
    pool.query(
      `SELECT (started_at AT TIME ZONE 'UTC')::date::text AS day, count(*) calls,
       sum(input_tokens) input, sum(output_tokens) output, count(*) FILTER(WHERE status>=400) errors
       FROM calls WHERE workspace_id=$2 AND ($1::uuid IS NULL OR project_id=$1) AND started_at >= (${weekStart}) GROUP BY 1`, args,
    ),
    projectId ? null : pool.query(
      `SELECT provider,count(*) AS calls FROM calls
       WHERE workspace_id=$1 AND provider IS NOT NULL AND started_at >= (${weekStart})
       GROUP BY provider ORDER BY calls DESC,provider`, [defaultWorkspaceId],
    ),
  ]);
  const totals = summary.rows[0];
  const byDay = new Map(days.rows.map((row) => [row.day, row]));
  const today = Date.now();
  const series = Array.from({ length: 7 }, (_, index) => {
    const day = dayKey(today - (6 - index) * 86400000);
    return { day, ...byDay.get(day) };
  });
  const counts = series.map((row) => Number(row.calls ?? 0));
  const routed = distribution?.rows ?? [];
  const routedTotal = routed.reduce((sum, row) => sum + Number(row.calls), 0);
  const shown = routed.slice(0, 4);
  const remainder = routedTotal - shown.reduce((sum, row) => sum + Number(row.calls), 0);

  return (
    <>
      <div className="metrics inference-metrics" aria-label="Lifetime metrics">
        {[
          [Activity, "API calls", "calls", "orange"],
          [Boxes, "Input tokens", "input", "violet"],
          [Layers3, "Output tokens", "output", "blue"],
          [Terminal, "Failed calls", "errors", "rose"],
        ].map(([Icon, label, key, tone]) => (
          <div className="metric inference-metric" data-tone={tone} key={key}>
            <span><i className="metric-icon"><Icon size={15} aria-hidden="true" /></i>{label}</span>
            <strong>{number(totals[key])}</strong>
            <div className="metric-caption">
              <small>{totals.estimated && (key === "input" || key === "output") ? "Includes estimates" : "All time"}</small>
              <DotColumns values={series.map((day) => day[key] ?? 0)} rows={5} compact />
            </div>
          </div>
        ))}
      </div>
      <div className={projectId ? "usage-panels" : "usage-panels usage-panels-workspace"}>
        <section className="panel usage-panel">
          <div className="sectionhead">
            <h2>Request activity</h2>
            <span className="period">Last 7 days · UTC</span>
          </div>
          <p className="usage-total"><strong>{number(counts.reduce((sum, value) => sum + value, 0))}</strong> requests</p>
          <DotColumns values={counts} rows={11} />
          <ul className="activity-days">
            {series.map(({ day }, index) => <li key={day}>
              <strong aria-label={counts[index] + " requests"}>{number(counts[index])}</strong>
              <time dateTime={day}>{dayLabel.format(new Date(day))}</time>
            </li>)}
          </ul>
        </section>
        {!projectId && (
          <section className="panel usage-panel">
            <div className="sectionhead">
              <h2>Traffic by provider</h2>
              <Link className="usage-link" href="/providers/health" aria-label="Open provider health"><ArrowUpRight size={16} /></Link>
            </div>
            {shown.length ? (
              <>
                <p className="usage-total"><strong>{number(routedTotal)}</strong> routed requests</p>
                <ul className="provider-traffic">
                  {[...shown, ...(remainder ? [{ provider: "other", calls: remainder }] : [])].map(({ provider, calls }, index) =>
                    <li key={provider} data-tone={["orange", "violet", "blue", "rose", "orange"][index]}>
                      <div><span>{providers[provider]?.name ?? "Other providers"}</span><strong>{number(calls)}</strong></div>
                      <progress value={calls} max={routedTotal} aria-label={providers[provider]?.name ?? "Other providers"} />
                    </li>,
                  )}
                </ul>
              </>
            ) : <div className="usage-empty"><Radio size={18} /><p>No routed requests in the last 7 days.</p></div>}
          </section>
        )}
      </div>
    </>
  );
}
