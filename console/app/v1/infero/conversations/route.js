import { withConversationProject } from "../../../../lib/conversation-http";
import { createConversation } from "../../../../lib/conversations";
import { readJson } from "../../../../lib/space";

export function POST(request) {
  return withConversationProject(request, async ({ db, projectId, headers, fail }) => {
    let input;
    try {
      input = await readJson(request, 65536, { allowEmpty: true });
    } catch (error) {
      if (error.status) return fail(error.status, error.message);
      throw error;
    }
    if (Object.keys(input).length)
      return fail(400, "Conversation creation accepts only an empty JSON object");

    const conversation = await createConversation(db, projectId);
    return Response.json(conversation, { status: 201, headers });
  });
}
