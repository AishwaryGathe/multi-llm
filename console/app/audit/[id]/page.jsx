import Link from "next/link";
import { notFound } from "next/navigation";
import Dashboard from "../../dashboard";
import { defaultWorkspaceId } from "../../../lib/workspaces";
import { pool } from "../../../lib/db";
import { isRequestId } from "../../../lib/request-id";

export const dynamic = "force-dynamic";
export const metadata = { title: "Request details" };

export default async function RequestDetails({ params }) {
  const { id } = await params;
  if (!isRequestId(id)) notFound();
  const [{ rows: [call] }, { rows: attempts }] = await Promise.all([
    pool.query(`SELECT c.id,c.source,c.started_at,c.status,c.duration_ms,c.error_message,
      c.served_model,c.routing_note,p.name AS project_name
      FROM calls c LEFT JOIN projects p ON p.id=c.project_id WHERE c.id=$1 AND c.workspace_id=$2`, [id, defaultWorkspaceId]),
    pool.query(`SELECT attempt_no,provider,model,started_at,duration_ms,first_text_ms,outcome,reason
      FROM call_attempts WHERE call_id=$1 AND EXISTS (SELECT 1 FROM calls WHERE id=$1 AND workspace_id=$2)
      ORDER BY attempt_no`, [id, defaultWorkspaceId]),
  ]);
  if (!call) notFound();
  return (
    <Dashboard section="Audit log" title="Request details"
      action={<Link className="secondary" href="/audit">Back to audit log</Link>}>
      <section className="panel">
        <h2>Request</h2>
        <dl className="key-dates">
          <div><dt>Request ID</dt><dd><code>{id}</code></dd></div>
          <div><dt>Started</dt><dd>{call.started_at.toISOString()}</dd></div>
          <div><dt>Source</dt><dd>{call.project_name ?? (call.source === "chat" ? "Console chat" : "Product API")}</dd></div>
          <div><dt>Outcome</dt><dd>{call.status ?? "Pending"}{call.error_message && " · " + call.error_message}</dd></div>
          <div><dt>Duration</dt><dd>{call.duration_ms === null ? "—" : call.duration_ms + " ms"}</dd></div>
          <div><dt>Model</dt><dd>{call.served_model ?? "—"}</dd></div>
        </dl>
      </section>
      <section className="panel">
        <h2>Routing attempts</h2>
        {attempts.length ? (
          <div className="audit-scroll">
            <table>
              <thead><tr>
                {["Order", "Provider / Model", "Started (UTC)", "Outcome", "First text", "Duration", "Reason"]
                  .map((label) => <th key={label}>{label}</th>)}
              </tr></thead>
              <tbody>
                {attempts.map((attempt) => (
                  <tr key={attempt.attempt_no}>
                    <td>{attempt.attempt_no}</td>
                    <td>{attempt.provider}<small>{attempt.model}</small></td>
                    <td>{attempt.started_at.toISOString()}</td>
                    <td>{attempt.outcome}</td>
                    <td>{attempt.first_text_ms === null ? "—" : attempt.first_text_ms + " ms"}</td>
                    <td>{attempt.duration_ms === null ? "—" : attempt.duration_ms + " ms"}</td>
                    <td>{attempt.reason ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p>{call.routing_note ?? "No routing attempts were recorded for this request."}</p>}
      </section>
    </Dashboard>
  );
}
