const tools = new Map([
  ["uppercase", {
    description: "Convert text to uppercase.",
    run: (text) => text.toUpperCase(),
  }],
  ["count_characters", {
    description: "Count Unicode code points in text.",
    run: (text) => String(Array.from(text).length),
  }],
]);

export function agentToolDefinitions(names) {
  return names.map((name) => ({
    type: "function",
    function: {
      name, description: tools.get(name).description,
      parameters: { type: "object", properties: { text: { type: "string" } },
        required: ["text"], additionalProperties: false },
    },
  }));
}

export function isAgentTool(name) {
  return tools.has(name);
}

export function invokeAgentTool(name, encodedArguments, signal) {
  signal.throwIfAborted();
  const args = JSON.parse(encodedArguments);
  if (!args || typeof args.text !== "string" || Object.keys(args).length !== 1 ||
      Buffer.byteLength(args.text) > 4096) throw new Error("Invalid tool arguments");
  const result = tools.get(name).run(args.text);
  signal.throwIfAborted();
  return result;
}
