import { randomUUID } from "node:crypto";
import { authenticateProductRequest } from "./api-keys.js";
import { pool } from "./db.js";
import { errorResponse } from "./stream-response.js";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function withConversationProject(request, handle, conversationId) {
  return withProductProject(request, handle, { resource: "Conversation", resourceId: conversationId });
}

export async function withProductProject(request, handle, { resource, resourceId }) {
  const id = randomUUID();
  const headers = { "X-Request-Id": id, "Cache-Control": "private, no-store" };
  function fail(status, error, param) {
    const response = errorResponse({ id, status, error, param }, true);
    response.headers.set("Cache-Control", headers["Cache-Control"]);
    return response;
  }
  const notFound = () => fail(404, resource + " not found");
  try {
    const key = await authenticateProductRequest(pool, request);
    if (!key) return fail(401, "Invalid, expired, or revoked project key");
    if (resourceId !== undefined && !uuid.test(resourceId)) return notFound();
    return await handle({ db: pool, projectId: key.project_id, workspaceId: key.workspace_id, keyId: key.id, headers, fail, notFound });
  } catch {
    return fail(503, resource + " storage is temporarily unavailable");
  }
}
