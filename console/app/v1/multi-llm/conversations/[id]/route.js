import { withConversationProject } from "../../../../../lib/conversation-http";
import { deleteConversation, getConversation } from "../../../../../lib/conversations";

export async function GET(request, { params }) {
  const { id } = await params;
  return withConversationProject(request, async ({ db, projectId, headers, notFound }) => {
    const conversation = await getConversation(db, id, projectId);
    return conversation ? Response.json(conversation, { headers }) : notFound();
  }, id);
}

export async function DELETE(request, { params }) {
  const { id } = await params;
  return withConversationProject(request, async ({ db, projectId, headers, notFound }) => {
    return await deleteConversation(db, id, projectId)
      ? new Response(null, { status: 204, headers })
      : notFound();
  }, id);
}
