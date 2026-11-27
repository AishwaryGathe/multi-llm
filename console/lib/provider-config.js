export const spaceId = "AishwaryGathe/gemma4-api";

export const providers = {
  gemma: {
    name: "Hugging Face",
    subtitle: "Gemma 4 E2B",
    models: ["gemma-4-e2b"],
  },
  nvidia: {
    name: "NVIDIA",
    subtitle: "Hosted model catalog",
    url: "https://integrate.api.nvidia.com/v1/chat/completions",
    checkModel: "nvidia/nemotron-3.5-bolt-e4b",
  },
  inception: {
    name: "Inception",
    subtitle: "Mercury 3",
    url: "https://api.inceptionlabs.ai/v1/chat/completions",
    models: ["mercury-3"],
    tokenField: "max_completion_tokens",
    reasoningEffort: "instant",
  },
  groq: {
    name: "Groq",
    subtitle: "GPT-OSS 20B and 120B",
    url: "https://api.groq.com/openai/v1/chat/completions",
    models: ["openai/gpt-oss-20b", "openai/gpt-oss-120b"],
    tokenField: "max_completion_tokens",
    reasoningEffort: "low",
  },
  cloudflare: {
    name: "Cloudflare Workers AI",
    subtitle: "Llama 3.1 and Gemma 4",
    models: ["@cf/meta/llama-3.1-8b-instruct", "@cf/google/gemma-4-26b-a4b-it"],
    requiresAccountId: true,
  },
  openrouter: {
    name: "OpenRouter",
    subtitle: "Explicit free model variants",
    url: "https://openrouter.ai/api/v1/chat/completions",
    models: ["google/gemma-4-26b-a4b-it:free", "nvidia/nemotron-3.5-lightning:free"],
  },
  gemini: {
    name: "Google Gemini",
    subtitle: "Gemini 3.1 Flash-Lite",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    models: ["gemini-3.1-flash-lite"],
    reasoningEffort: "minimal",
  },
};

export function isCloudflareAccountId(value) {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
}
