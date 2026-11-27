import { randomUUID } from "node:crypto";
import { authenticateProductRequest } from "./api-keys.js";
import { capabilityCatalogVersion, deploymentCapabilities } from "./model-capabilities.js";
import { pool } from "./db.js";
import { routeDeployments, routingModelId, workspaceRouting } from "./routing-models.js";
import { errorResponse } from "./stream-response.js";

function publicModels(policy) {
  const routes = policy.routing_models ?? workspaceRouting(policy);
  const models = new Map();
  for (const deployment of routeDeployments(routes)) {
    const id = routingModelId(deployment);
    models.set(id, {
      id, object: "model", created: 0, owned_by: deployment.provider,
      multi_llm: { capability_catalog_version: capabilityCatalogVersion, capabilities: deploymentCapabilities(deployment) },
    });
  }
  return models;
}

export async function modelDiscoveryResponse(request, modelId) {
  const id = randomUUID();
  const headers = { "X-Request-Id": id, "Cache-Control": "private, no-store" };
  function fail(status, error, code) {
    const response = errorResponse({ id, status, error, code }, true);
    response.headers.set("Cache-Control", headers["Cache-Control"]);
    return response;
  }
  try {
    const key = await authenticateProductRequest(pool, request);
    if (!key) return fail(401, "Invalid, expired, or revoked project key");

    const { rows: [policy] } = await pool.query(
      `SELECT p.routing_models, s.*
       FROM projects p JOIN inference_settings s ON s.workspace_id=p.workspace_id
       WHERE p.id=$1 AND p.workspace_id=$2`,
      [key.project_id, key.workspace_id],
    );
    if (!policy) return fail(503, "Model policy unavailable");

    const models = publicModels(policy);
    if (modelId === undefined) {
      return Response.json({ object: "list", data: [...models.values()] }, { headers });
    }
    const model = models.get(modelId);
    if (!model) return fail(404, "Unknown model", "model_not_found");
    return Response.json(model, { headers });
  } catch {
    return fail(503, "Model discovery is temporarily unavailable");
  }
}
