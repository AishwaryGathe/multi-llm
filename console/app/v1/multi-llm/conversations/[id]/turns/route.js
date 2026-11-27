import { createHash } from "node:crypto";
import { validToolResult } from "../../../../../../lib/chat-tools";
import { normalizeChatRequest } from "../../../../../../lib/chat-request";
import { withConversationProject } from "../../../../../../lib/conversation-http";
import { claimConversationTurn, commitConversationTurn, failConversationTurn } from "../../../../../../lib/conversation-turns";
import { runInference } from "../../../../../../lib/inference";
import { readJson } from "../../../../../../lib/space";
import { completionBody, errorResponse } from "../../../../../../lib/stream-response";

export const maxDuration = 200;

const turnOptions = new Set(["model", "max_tokens", "max_completion_tokens",
  "tools", "tool_choice", "parallel_tool_calls"]);

function sortedObject(_key, value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
    : value;
}

export async function POST(request, { params }) {
  const { id: pathId } = await params;
  const id = pathId.toLowerCase();
  return withConversationProject(request, async ({ db, projectId, workspaceId, keyId, headers, fail, notFound }) => {
    const key = request.headers.get("idempotency-key");
    if (!key || !/^[\x21-\x7e]{1,128}$/.test(key))
      return fail(400, "Idempotency-Key must contain 1 to 128 visible ASCII characters", "Idempotency-Key");

    let prepared, expectedRevision, toolResults, options;
    try {
      const input = await readJson(request);
      const { message, expected_revision, tool_results, ...rest } = input;
      expectedRevision = expected_revision;
      toolResults = tool_results;
      options = rest;
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
          expectedRevision === Number.MAX_SAFE_INTEGER)
        return fail(400, "expected_revision must be a nonnegative safe integer below the maximum safe integer", "expected_revision");
      if (Object.keys(options).some((name) => !turnOptions.has(name)))
        return fail(400, "Unsupported turn option");
      if (toolResults === undefined ? message?.role !== "user" :
          message !== undefined || !Array.isArray(toolResults) || !toolResults.length ||
          toolResults.length > 128 || !toolResults.every(validToolResult))
        return fail(400, "Send one user message or a batch of tool results", "message");
      // Tool-result correlation needs the stored assistant call; validate
      // standalone options now and validate the full history after the claim.
      prepared = normalizeChatRequest({ ...options,
        messages: [toolResults === undefined ? message : { role: "user", content: "Tool results" }],
      });
    } catch (error) {
      if (error.status) return fail(error.status, error.message, error.param);
      throw error;
    }

    const [, , canonical] = prepared.data;
    const newMessages = toolResults?.map(({ tool_call_id, content }) =>
      ({ role: "tool", tool_call_id, content })) ?? canonical.messages;
    const hashParts = [expectedRevision, toolResults ? newMessages : newMessages[0], canonical.model, canonical.maxTokens];
    if (canonical.toolConfig) {
      const { tools, choice } = canonical.toolConfig;
      hashParts.push(JSON.stringify({ tools, choice }, sortedObject));
    }
    const hash = createHash("sha256").update(JSON.stringify(hashParts)).digest("hex");
    const turn = { id, projectId, key, hash, expectedRevision };
    const claim = await claimConversationTurn(db, turn);
    if (claim.missing) return notFound();
    const conflict = () => fail(409, "Conversation revision or idempotency key conflicts");
    if (claim.conflict) return conflict();
    const success = (body) => Response.json(body, {
      headers: { ...headers, "X-Request-Id": body.completion.id.slice("chatcmpl-".length) },
      status: 200,
    });
    if (claim.replay) return success(claim.replay);
    const contextError = () => fail(400, "Conversation history exceeds the context limit", "message");
    if (claim.context) return contextError();

    let committed = false;
    try {
      request.signal.throwIfAborted();
      const messages = [...claim.messages, ...newMessages];
      if (Buffer.byteLength(JSON.stringify(messages)) > 65536) return contextError();
      let data;
      try {
        data = normalizeChatRequest({ ...options, messages }).data;
      } catch (error) {
        if (error.status) return fail(error.status, error.message, error.param);
        throw error;
      }
      const outcome = await runInference("product", async (client, callId) => {
        await client.query("UPDATE calls SET project_id=$2,key_id=$3,workspace_id=$4 WHERE id=$1", [callId, projectId, keyId, workspaceId]);
        return { data, projectId, workspaceId, stream: false };
      }, request.signal);
      if (outcome.error) {
        const response = errorResponse(outcome, true);
        response.headers.set("Cache-Control", headers["Cache-Control"]);
        return response;
      }
      request.signal.throwIfAborted();
      const completion = completionBody(outcome);
      const assistant = completion.choices[0].message;
      if (assistant.tool_calls) {
        const knownIds = new Set(messages.flatMap(({ tool_calls }) => tool_calls?.map(({ id }) => id) ?? []));
        if (assistant.tool_calls.some(({ id }) => knownIds.has(id)))
          return fail(502, "The provider returned a duplicate tool call ID");
      }
      const body = { conversation_id: id, revision: expectedRevision + 1, completion };
      committed = await commitConversationTurn(db, turn, claim.lease, [...newMessages, assistant], body);
      return committed ? success(body) : conflict();
    } finally {
      if (!committed) await failConversationTurn(db, turn, claim.lease);
    }
  }, id);
}
