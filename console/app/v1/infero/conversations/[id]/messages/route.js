import { withConversationProject } from "../../../../../../lib/conversation-http";
import { listConversationMessages } from "../../../../../../lib/conversations";

const maxPosition = 9223372036854775807n;

export async function GET(request, { params }) {
  const { id } = await params;
  return withConversationProject(request, async ({ db, projectId, headers, fail, notFound }) => {
    const query = new URL(request.url).searchParams;
    const limit = query.get("limit") ?? "50";
    const after = query.get("after");
    if (!/^(?:[1-9][0-9]?|100)$/.test(limit) || query.getAll("limit").length > 1)
      return fail(400, "limit must be an integer from 1 to 100", "limit");
    if (after !== null && (!/^(?:0|[1-9][0-9]{0,18})$/.test(after) ||
        BigInt(after) > maxPosition || query.getAll("after").length > 1))
      return fail(400, "after must be a valid message cursor", "after");

    const page = await listConversationMessages(db, id, projectId, after ?? "-1", Number(limit));
    return page ? Response.json(page, { headers }) : notFound();
  }, id);
}
