import Select from "../select";
import LiveRefresh from "./refresh";
import Link from "next/link";
import Dashboard from "../dashboard";
import { isRequestId } from "../../lib/request-id";
import { defaultWorkspaceId } from "../../lib/workspaces";
import { pool } from "../../lib/db";

export const dynamic = "force-dynamic";
export const metadata = { title: "Request audit" };

export default async function Audit({ searchParams }) {
  const params = await searchParams;
  const source = ["chat", "product"].includes(params.source)
    ? params.source
    : "";
  const requestId = typeof params.request_id === "string" ? params.request_id.trim() : "";
  const invalidId = requestId !== "" && !isRequestId(requestId);
  const page = Math.max(1, Math.min(1000000, parseInt(params.page, 10) || 1));
  const size = 50;
  const { rows } = invalidId ? { rows: [] } : await pool.query(
    `SELECT c.*, p.name AS project_name,k.prefix
    FROM calls c LEFT JOIN projects p ON p.id=c.project_id LEFT JOIN api_keys k ON k.id=c.key_id
    WHERE c.workspace_id=$5 AND ($1='' OR c.source=$1) AND ($4::uuid IS NULL OR c.id=$4) ORDER BY started_at DESC,c.id DESC LIMIT $2 OFFSET $3`,
    [source, size + 1, (page - 1) * size, requestId || null, defaultWorkspaceId],
  );
  const href = (n) =>
    "/audit?" + new URLSearchParams({ source, request_id: requestId, page: String(n) });
  return (
    <Dashboard
      section="Audit log"
      title="Request audit"
      description="Console chat and product inference requests, newest first."
    >
      <section className="panel">
        <form className="audit-filter" method="get">
          <Select key={source} label="Source" name="source" defaultValue={source} options={[
            { value: "", label: "All sources" },
            { value: "chat", label: "Console chat" },
            { value: "product", label: "Product API" },
          ]} />
          <label>
            Request ID
            <input name="request_id" defaultValue={requestId} placeholder="X-Request-Id" />
          </label>
          <button type="submit">Apply filters</button>
          <LiveRefresh />
        </form>
        {invalidId && <p role="alert">Enter a valid request ID.</p>}
        <div className="audit-scroll">
          <table>
            <thead>
              <tr>
                {[
                  "Started (UTC) / Request ID",
                  "Source / Product",
                  "Provider / Model",
                  "Outcome",
                  "Duration",
                  "Input tokens",
                  "Output tokens",
                  "Total tokens",
                ].map((col) => (
                  <th key={col}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, size).map((r) => (
                <tr key={r.id}>
                  <td>
                    {r.started_at.toISOString().slice(0, 19).replace("T", " ")}
                    <small><Link href={"/audit/" + r.id}>{r.id}</Link></small>
                  </td>
                  <td>
                    {r.source === "chat" ? "Console chat" : "Product API"}
                    <small>
                      {r.project_name}
                      {r.prefix && " · " + r.prefix + "…"}
                    </small>
                  </td>
                  <td>
                    {r.provider ?? "—"}
                    <small>{r.served_model}</small>
                    <small>{r.routing_note}</small>
                  </td>
                  <td>
                    {r.status ??
                      (Date.now() - r.started_at.getTime() > 210000
                        ? "Unfinished"
                        : "Pending")}
                    <small>{r.error_message}</small>
                  </td>
                  <td>
                    {r.duration_ms == null
                      ? "—"
                      : Number(r.duration_ms).toLocaleString() + " ms"}
                  </td>
                  <td>{r.input_tokens ?? "—"}</td>
                  <td>{r.output_tokens ?? "—"}</td>
                  <td>
                    {r.input_tokens == null
                      ? "—"
                      : r.input_tokens + r.output_tokens}
                    {r.input_tokens != null && (
                      <small>{r.estimated ? "Estimated" : "Measured"}</small>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!invalidId && !rows.length && <p className="empty">No requests on this page.</p>}
        <div className="audit-pages">
          {page > 1 && <Link href={href(page - 1)}>← Previous</Link>}
          <span>Page {page}</span>
          {rows.length > size && <Link href={href(page + 1)}>Next →</Link>}
        </div>
      </section>
    </Dashboard>
  );
}
