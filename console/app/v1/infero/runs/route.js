import { agentRunInput, createAgentRun } from "../../../../lib/agent-runs.js";
import { withProductProject } from "../../../../lib/conversation-http.js";
import { readJson } from "../../../../lib/space.js";

export function POST(request) {
  return withProductProject(request, async ({ db, workspaceId, projectId, keyId, headers, fail }) => {
    const key = request.headers.get("idempotency-key");
    if (!/^[!-~]{1,128}$/.test(key ?? ""))
      return fail(400, "Idempotency-Key must contain 1 to 128 visible ASCII characters", "Idempotency-Key");
    try {
      const input = agentRunInput(await readJson(request));
      const run = await createAgentRun(db, { workspace_id: workspaceId, project_id: projectId, id: keyId }, key, input);
      return run ? Response.json(run, { status: 202, headers }) : fail(409, "Idempotency key conflicts");
    } catch (error) {
      if (error.status) return fail(error.status, error.message, error.param);
      throw error;
    }
  }, { resource: "Agent run" });
}
