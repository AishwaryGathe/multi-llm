import Link from "next/link";
import Dashboard from "../../../dashboard";
import { pool } from "../../../../lib/db";
import {
  minimumCompletionRate, minimumSamples, modelPerformance, performanceKinds,
} from "../../../../lib/model-performance";

export const dynamic = "force-dynamic";
export const metadata = { title: "Fastest models" };

const statusLabels = {
  collecting: "Collecting data",
  unreliable: "Low completion rate",
};
const duration = (ms) => ms == null ? "—" : ms.toLocaleString("en-US") + " ms";

export default async function FastestModels({ searchParams }) {
  const { traffic } = await searchParams;
  const kind = typeof traffic === "string" && Object.hasOwn(performanceKinds, traffic)
    ? traffic : "console_chat";
  const rows = await modelPerformance(pool, kind);
  const ranked = rows.filter((row) => row.status === "ranked");
  const unranked = rows.filter((row) => row.status !== "ranked");
  const { latency } = performanceKinds[kind];

  return (
    <Dashboard section="Providers" title="Fastest models"
      description="Compare speed and reliability from actual requests over the last 24 hours."
      action={<Link className="secondary" href="/providers/health">Provider health</Link>}>
      <section className="panel performance-ranking">
        <div className="performance-tabs" aria-label="Traffic type" role="group">
          {Object.entries(performanceKinds).map(([key, { label }]) => (
            <Link className="secondary" key={key} aria-current={kind === key ? "page" : undefined}
              href={"/providers/health/models?traffic=" + key}>{label}</Link>
          ))}
        </div>
        <p>Ranking uses p90 latency. Models need at least {minimumSamples} attempts and a {minimumCompletionRate * 100}% completion rate.</p>
        <div className="audit-scroll">
          <table>
            <thead>
              <tr>{["Priority", "Model / Provider", "Attempts", "Completion rate",
                "Median " + latency.toLowerCase(), "p90 " + latency.toLowerCase(), "Last attempt (UTC)"]
                .map((label) => <th key={label}>{label}</th>)}</tr>
            </thead>
            <tbody>
              {[...ranked, ...unranked].map((row, index) => (
                <tr key={row.provider + ":" + row.model}>
                  <td>{row.status === "ranked" ? index + 1 : statusLabels[row.status]}</td>
                  <td>{row.model}<small>{row.provider}</small></td>
                  <td>{row.attempts}</td>
                  <td>{(row.successes * 100 / row.attempts).toFixed(1)}%</td>
                  <td>{duration(row.median_ms)}</td>
                  <td>{duration(row.p90_ms)}</td>
                  <td>{row.last_seen.toISOString().slice(0, 19).replace("T", " ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && <p className="empty">No completed attempts for this traffic type in the last 24 hours.</p>}
      </section>
    </Dashboard>
  );
}
