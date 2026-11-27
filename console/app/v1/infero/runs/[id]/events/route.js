import { listAgentRunEvents } from "../../../../../../lib/agent-runs.js";
import { withProductProject } from "../../../../../../lib/conversation-http.js";

const maxSequence = 9223372036854775807n;

export async function GET(request, { params }) {
  const { id } = await params;
  return withProductProject(request, async ({ db, workspaceId, projectId, headers, fail, notFound }) => {
    const query = new URL(request.url).searchParams;
    const limit = query.get("limit") ?? "50";
    const after = query.get("after") ?? "0";
    if (!/^(?:[1-9][0-9]?|100)$/.test(limit) || query.getAll("limit").length > 1)
      return fail(400, "limit must be an integer from 1 to 100", "limit");
    if (!/^(?:0|[1-9][0-9]{0,18})$/.test(after) || BigInt(after) > maxSequence || query.getAll("after").length > 1)
      return fail(400, "after must be a valid event cursor", "after");

    const page = await listAgentRunEvents(db, id, workspaceId, projectId, after, Number(limit));
    return page ? Response.json(page, { headers }) : notFound();
  }, { resource: "Agent run", resourceId: id });
}
