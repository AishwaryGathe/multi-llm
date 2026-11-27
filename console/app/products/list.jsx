import Link from "next/link";
import { Folder, ChevronRight, ArrowUpRight } from "lucide-react";
import { defaultWorkspaceId } from "../../lib/workspaces";
import { pool } from "../../lib/db";
export default async function Products({ overview = false }) {
  const projects = (
    await pool.query(
      `SELECT p.*,count(c.id)::int calls FROM projects p LEFT JOIN calls c ON c.project_id=p.id
       WHERE p.workspace_id=$2 GROUP BY p.id ORDER BY p.created_at DESC,p.id LIMIT $1`,
      [overview ? 6 : null, defaultWorkspaceId],
    )
  ).rows;
  return (
    <section className="panel" id="projects">
      <div className="sectionhead">
        <h2>
          {overview ? "Recent products" : <>Products <sup>{projects.length}</sup></>}
        </h2>
        {overview && <Link className="doclink" href="/products">View all products <ArrowUpRight size={15} /></Link>}
      </div>
      {projects.length && overview ? (
        <div className="audit-scroll product-overview-table">
          <table>
            <thead><tr><th>Product</th><th>Routing</th><th>API calls</th></tr></thead>
            <tbody>
              {projects.map((project) => (
                <tr key={project.id}>
                  <td><Link href={"/products/" + project.id}><Folder size={15} aria-hidden="true" />{project.name}</Link></td>
                  <td><span className="routing-tag">{project.quality_eval_run_id ? "Quality priority" : project.prioritize_fast_models ? "Speed priority" : project.routing_models ? "Custom" : "Workspace default"}</span></td>
                  <td>{project.calls.toLocaleString("en-US")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : projects.length ? (
        projects.map((p) => (
          <Link className="row" key={p.id} href={"/products/" + p.id}>
            <Folder size={18} />
            <b>{p.name}</b>
            <span>{p.calls.toLocaleString("en-US")} calls</span>
            <ChevronRight size={16} />
          </Link>
        ))
      ) : (
        <div className="empty">
          <Folder />
          <div>
            <b>No projects yet</b>
            <p>Create a project to issue your first API key.</p>
          </div>
        </div>
      )}{" "}
    </section>
  );
}
