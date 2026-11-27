import { authenticateProductRequest } from "../../../../lib/api-keys";
import { readChatRequest } from "../../../../lib/chat-request";
import { runInference, rejectCall } from "../../../../lib/inference";
import { completionBody, streamCompletion } from "../../../../lib/stream-response";

export const maxDuration = 200;

export function POST(request) {
  return streamCompletion(
    (signal, onDelta) => runInference("product", async (db, id) => {
      const key = await authenticateProductRequest(db, request);
      if (!key) rejectCall(401, "Invalid, expired, or revoked project key");

      await db.query("UPDATE calls SET project_id=$2,key_id=$3,workspace_id=$4 WHERE id=$1", [
        id, key.project_id, key.id, key.workspace_id,
      ]);
      const chat = await readChatRequest(request);
      const allowCache = !request.headers.get("cache-control")?.split(",").some((value) =>
        ["no-store", "private"].includes(value.trim().toLowerCase()));
      const queued = process.env.INFERENCE_QUEUE_ENABLED === "1" &&
        request.headers.get("x-multi-llm-queue") === "1";
      if (queued && (chat.stream || chat.data[2].imageCount || !allowCache))
        rejectCall(400, "Queued inference requires buffered text without private or no-store cache control");
      return { ...chat, projectId: key.project_id, workspaceId: key.workspace_id, allowCache, queued };
    }, signal, onDelta),
    request.signal,
    completionResponse,
  );
}

function completionResponse(outcome) {
  return Response.json(completionBody(outcome), { headers: { "X-Request-Id": outcome.id, ...(outcome.result.cacheHit && { "X-Multi-LLM-Cache": "HIT" }) } });
}
