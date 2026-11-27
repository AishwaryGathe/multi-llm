import { hostedChat } from "./hosted-chat.js";
import { providers, spaceId } from "./provider-config.js";

async function checkHuggingFace(key, signal) {
  const options = { headers: { Authorization: "Bearer " + key }, signal, redirect: "error" };
  for (const path of ["/api/whoami-v2", "/api/spaces/" + spaceId + "/auth-check"]) {
    const response = await fetch("https://huggingface.co" + path, options);
    await response.body?.cancel();
    if (!response.ok) throw Object.assign(new Error("Hugging Face connection check failed."), {
      upstreamStatus: response.status,
    });
  }
}

export async function checkProviderConnection(provider, credential) {
  const signal = AbortSignal.timeout(15000);
  try {
    if (provider === "gemma") await checkHuggingFace(credential.key, signal);
    else {
      const { checkModel, models } = providers[provider];
      await hostedChat(provider, credential, ["Reply with exactly the word OK.", provider === "nvidia" || provider === "inception" ? 32 : 128], checkModel ?? models[0], signal);
    }
    return {};
  } catch (error) {
    const status = error.upstreamStatus;
    if (status === 401) return { status: 422, message: "The provider rejected this API key." };
    if (status === 403 || (provider === "gemma" && status === 404))
      return { status: 422, message: "This key does not have access to the configured service." };
    if (status === 402 || status === 429)
      return { status: 503, message: "The provider has reached a quota or rate limit. Try again later." };
    if (signal.aborted)
      return { status: 504, message: "The connection check timed out. Try again." };
    return { status: 503, message: "The provider could not complete the connection check. Try again." };
  }
}
