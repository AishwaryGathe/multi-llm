import { getAgentRun } from "../../../../../lib/agent-runs.js";
import { withProductProject } from "../../../../../lib/conversation-http.js";

export async function GET(request, { params }) {
  const { id } = await params;
  return withProductProject(request, async ({ db, workspaceId, projectId, headers, notFound }) => {
    const run = await getAgentRun(db, id, workspaceId, projectId);
    return run ? Response.json(run, { headers }) : notFound();
  }, { resource: "Agent run", resourceId: id });
}
