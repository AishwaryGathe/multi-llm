import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Dashboard from "../../dashboard";
import { isAdmin, sessionCookie } from "../../../lib/admin";
import { defaultWorkspaceId } from "../../../lib/workspaces";
import { pool } from "../../../lib/db";
import { providers } from "../../../lib/provider-config";
import { providerCredentialStatus } from "../../../lib/provider-credentials";

export const dynamic = "force-dynamic";
export const metadata = { title: "Provider health" };

async function saveAvailability(form) {
  "use server";
  if (!await isAdmin((await cookies()).get(sessionCookie)?.value))
    throw new Error("Sign in required");
  const disabled = [...new Set(form.getAll("disabled"))];
  if (disabled.some((provider) => !Object.hasOwn(providers, provider)))
    throw new Error("Unknown provider");
  await pool.query("UPDATE inference_settings SET disabled_providers=$1 WHERE workspace_id=$2", [disabled, defaultWorkspaceId]);
  redirect("/providers/health?saved=1");
}

const percent = (part, total) => total ? Math.round(part * 100 / total) + "%" : "—";

export default async function Health({ searchParams }) {
  const [{ rows: [settings] }, { rows }, params, credentials] = await Promise.all([
    pool.query("SELECT disabled_providers FROM inference_settings WHERE workspace_id=$1", [defaultWorkspaceId]),
    pool.query(`SELECT provider,model,GROUPING(model) AS provider_total,count(*) AS attempts,
      count(*) FILTER (WHERE outcome='succeeded') AS successes,
      count(*) FILTER (WHERE rate_limited) AS rate_limits,
      count(*) FILTER (WHERE outcome='succeeded' AND attempt_no > 1) AS fallbacks,
      round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)) AS p95_ms
      FROM call_attempts
      WHERE EXISTS (SELECT 1 FROM calls WHERE id=call_id AND workspace_id=$1)
        AND started_at >= now()-interval '24 hours' AND outcome IN ('succeeded','failed')
      GROUP BY GROUPING SETS ((provider),(provider,model))
      ORDER BY provider,provider_total DESC,model`, [defaultWorkspaceId]),
    searchParams,
    providerCredentialStatus(pool),
  ]);
  return (
    <Dashboard section="Providers" title="Provider health"
      action={<Link className="secondary" href="/providers/health/models">Fastest models</Link>}
      description="Provider and model results for the last 24 hours.">
      <section className="panel">
        <h2>Provider availability</h2>
        <form action={saveAvailability}>
          <p>Disabled providers are skipped for new chat and product requests.</p>
          {Object.entries(providers).map(([provider, { name }]) => (
            <label className="provider-toggle" key={provider}>
              <input type="checkbox" name="disabled" value={provider}
                defaultChecked={settings.disabled_providers.includes(provider)} />
              Disable {name}
              {!credentials.has(provider) && <small>API key missing</small>}
            </label>
          ))}
          <button className="primary">Save availability</button>
          {params.saved && <p role="status">Provider availability saved.</p>}
        </form>
      </section>
      <section className="panel">
        <h2>Last 24 hours</h2>
        <p>Fallback rate is the share of successes served after an earlier model was skipped or failed.</p>
        <div className="audit-scroll">
          <table>
            <thead>
              <tr>{["Provider / Model", "Attempts", "Success rate", "p95 latency", "Rate limits", "Fallback rate"]
                .map((label) => <th key={label}>{label}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={JSON.stringify([row.provider, row.model, row.provider_total])}>
                  <td>{row.provider_total ? <strong>{providers[row.provider]?.name ?? row.provider}</strong> : row.model}</td>
                  <td>{row.attempts}</td>
                  <td>{percent(row.successes, row.attempts)}</td>
                  <td>{row.p95_ms == null ? "—" : row.p95_ms + " ms"}</td>
                  <td>{row.rate_limits}</td>
                  <td>{percent(row.fallbacks, row.successes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && <p className="empty">No completed provider attempts in the last 24 hours.</p>}
      </section>
    </Dashboard>
  );
}
