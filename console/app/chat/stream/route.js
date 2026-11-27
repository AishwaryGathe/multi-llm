import { providers } from "../../../lib/provider-config";
import { routingModels } from "../../../lib/routing-models";
import { isAdmin, sessionCookie } from "../../../lib/admin";
import { readJson } from "../../../lib/space";
import { streamCompletion } from "../../../lib/stream-response";
import { runInference, rejectCall } from "../../../lib/inference";

export const maxDuration = 200;

export function POST(request) {
  return streamCompletion(
    (signal, onDelta, onProgress) => runInference("chat", async () => {
      if (!await isAdmin(request.cookies.get(sessionCookie)?.value))
        rejectCall(401, "Sign in to Multi-LLM to send a message.");
      const { turns, continuation = false, selection = { provider: "auto" } } =
        await readJson(request, 131072);
      if (
        !selection ||
        (selection.provider !== "auto" && !Object.hasOwn(providers, selection.provider)) ||
        (selection.model && !routingModels.some(
          ({ provider, model }) => provider === selection.provider && model === selection.model,
        ))
      )
        rejectCall(400, "Choose an available provider and model.");
      if (
        !Array.isArray(turns) ||
        !turns.length ||
        typeof continuation !== "boolean" ||
        turns.length % 2 !== (continuation ? 0 : 1) ||
        turns.some(
          (t, i) =>
            t?.role !== (i % 2 ? "assistant" : "user") ||
            typeof t.content !== "string" ||
            !t.content.trim(),
        )
      )
        rejectCall(400, "Send a nonempty message.");
      const instruction = continuation
        ? "Resume the last assistant answer exactly where it stopped. Return only the remaining text, without repeating the existing answer."
        : "Answer the last user message. Give a complete, concise answer. Unless the user requests a longer treatment, aim for at most 350 words and finish the explanation.";
      const prompt = instruction + "\n\n" + JSON.stringify(turns);
      if (Buffer.byteLength(prompt) > 64000)
        rejectCall(
          413,
          "This conversation is too long. Start a new chat or shorten your message.",
        );
      return { data: [prompt, 1024], selection, stream: true };
    }, signal, onDelta, onProgress),
    request.signal,
  );
}
