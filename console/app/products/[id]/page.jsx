import { notFound } from "next/navigation";
import { Activity, ArrowRight, KeyRound, Route, SlidersHorizontal } from "lucide-react";
import Dashboard from "../../dashboard";
import RoutingPicker from "./routing-picker";
import Usage from "../../usage";
import { ProjectKeys } from "../../controls";
import { saveProjectCache, saveProjectLimits, saveProjectRouting } from "../../actions";
import { defaultWorkspaceId } from "../../../lib/workspaces";
import { pool } from "../../../lib/db";
import { monthlyUsage } from "../../../lib/project-limits";
import { isRequestId } from "../../../lib/request-id";
import { routingModelId, routingModels } from "../../../lib/routing-models";

export const dynamic = "force-dynamic";
export const metadata = { title: "Product" };

export default async function Product({ params, searchParams }) {
  const { id } = await params;
  if (!isRequestId(id)) notFound();
  const { rows: [current] } = await pool.query(
    `SELECT name,requests_per_minute,concurrent_requests,monthly_token_budget,
       routing_models,prioritize_fast_models,quality_eval_run_id,quality_task_class,semantic_cache_enabled FROM projects WHERE id=$1 AND workspace_id=$2`,
    [id, defaultWorkspaceId],
  );
  if (!current) notFound();

  const [usage, { cache, limits, routing }, { rows: keys }] = await Promise.all([
    monthlyUsage(pool, id),
    searchParams,
    pool.query(
      `SELECT id,prefix,revoked_at,created_at,expires_at,last_used_at,rotated_at,
         expires_at <= now() AS expired
       FROM api_keys WHERE project_id=$1 ORDER BY created_at DESC,id DESC`,
      [id],
    ),
  ]);
  const activeKeys = keys.filter((key) => !key.revoked_at && !key.expired).length;
  const used = BigInt(usage.tokens);
  const budget = current.monthly_token_budget && BigInt(current.monthly_token_budget);
  const committedPercent = budget ? Number((used * 100n) / budget) : 0;

  return (
    <Dashboard section="Products" parent title={current.name}
      description="Manage which models serve this product, how much it can use, and which clients can call it.">
      <div className="product-detail">
        <div className="product-summary" aria-label="Current product settings">
          <a href="#project-routing">
            <Route size={19} aria-hidden="true" />
            <span><small>Model routing</small><strong>{current.routing_models ? "Custom policy" : "Workspace default"}</strong></span>
            <ArrowRight size={15} aria-hidden="true" />
          </a>
          <a href="#project-limits">
            <SlidersHorizontal size={19} aria-hidden="true" />
            <span><small>Rate limit</small><strong>{current.requests_per_minute.toLocaleString("en-US")} requests/min</strong></span>
            <ArrowRight size={15} aria-hidden="true" />
          </a>
          <a href="#api-keys">
            <KeyRound size={19} aria-hidden="true" />
            <span><small>API access</small><strong>{activeKeys} active {activeKeys === 1 ? "key" : "keys"}</strong></span>
            <ArrowRight size={15} aria-hidden="true" />
          </a>
        </div>

        <div className="product-config">
          <section className="panel product-panel" id="project-routing">
            <h2>Project routing</h2>
            <p className="product-help">Set the model policy shared by every key for this product.</p>
            <form className="product-settings" action={saveProjectRouting.bind(null, id)}>
              <RoutingPicker
                key={JSON.stringify([current.routing_models, current.prioritize_fast_models, current.quality_eval_run_id, current.quality_task_class])}
                initialModels={current.routing_models?.map(routingModelId)}
                initialPriority={current.prioritize_fast_models}
                initialQualityRun={current.quality_eval_run_id}
                initialQualityClass={current.quality_task_class}
                options={routingModels.map((entry) => ({ id: routingModelId(entry), label: entry.label }))}
              />
              <div className="product-form-footer">
                <button className="primary" type="submit">Save routing</button>
                {routing === "saved" && <p role="status">Routing saved.</p>}
                {routing === "invalid" && <p role="alert">Choose at least one available model and remove any duplicates.</p>}
                {routing === "quality-invalid" && <p role="alert">Use a saved evaluation run with a custom model policy and speed priority off.</p>}
              </div>
            </form>
          </section>

          <section className="panel product-panel">
            <h2>Semantic cache</h2>
            <form className="product-settings" action={saveProjectCache.bind(null, id)}>
              <label className="provider-fallback">
                <input type="checkbox" name="semantic_cache_enabled" defaultChecked={current.semantic_cache_enabled} />
                <span>Cache eligible buffered responses for 15 minutes</span>
              </label>
              <div className="product-form-footer">
                <button className="primary" name="action" value="save">Save cache setting</button>
                <button name="action" value="clear">Clear cached responses</button>
                {cache === "saved" && <p role="status">Cache updated.</p>}
              </div>
            </form>
          </section>

          <section className="panel product-panel" id="project-limits">
            <h2>Project limits</h2>
            <div className="product-budget">
              <span>Monthly token usage · UTC</span>
              <strong>{used.toLocaleString("en-US")}</strong>
              {budget && (
                <progress aria-label="Monthly token budget used" max="100" value={Math.min(100, committedPercent)} />
              )}
              <small>{budget ? "of " + budget.toLocaleString("en-US") + " tokens" : "Unlimited budget"}
                {usage.estimated && " · Includes estimates"}</small>
            </div>
            <form className="product-settings" action={saveProjectLimits.bind(null, id)}>
              <div className="product-limit-fields">
                <label>
                  Requests per minute
                  <input type="number" name="requests_per_minute" min="1" max="2147483647"
                    defaultValue={current.requests_per_minute} required />
                </label>
                <label>
                  Concurrent requests
                  <input type="number" name="concurrent_requests" min="1" max="2147483647"
                    defaultValue={current.concurrent_requests} required />
                </label>
              </div>
              <label>
                Monthly token budget
                <input type="number" name="monthly_token_budget" min="1" max={Number.MAX_SAFE_INTEGER}
                  defaultValue={current.monthly_token_budget ?? ""} placeholder="Unlimited" />
              </label>
              <div className="product-form-footer">
                <button className="primary" type="submit">Save limits</button>
                {limits === "saved" && <p role="status">Limits saved.</p>}
                {limits === "invalid" && <p role="alert">Enter whole numbers within the allowed ranges.</p>}
              </div>
            </form>
          </section>
        </div>

        <section className="panel product-panel" id="api-keys">
          <h2>API keys</h2>
          <p className="product-help">Issue a key for a client, or rotate an existing key with time to switch over.</p>
          <ProjectKeys id={id} keys={keys.map((key) => ({
            id: key.id,
            prefix: key.prefix,
            createdAt: key.created_at.toISOString(),
            expiresAt: key.expires_at?.toISOString(),
            lastUsedAt: key.last_used_at?.toISOString(),
            expired: key.expired,
            revoked: Boolean(key.revoked_at),
            rotated: Boolean(key.rotated_at),
          }))} />
        </section>

        <section className="product-activity" aria-labelledby="product-activity-title">
          <h2 id="product-activity-title"><Activity size={17} aria-hidden="true" /> Product usage</h2>
          <Usage projectId={id} />
        </section>
      </div>
    </Dashboard>
  );
}
