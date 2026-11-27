const namePattern = /^[a-zA-Z0-9_-]{1,64}$/;
const idPattern = /^[^\s\p{Cc}]{1,128}$/u;

export const toolFields = ["tools", "tool_choice", "parallel_tool_calls", "functions", "function_call"];

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function only(value, fields) {
  return object(value) && Object.keys(value).every((key) => fields.includes(key));
}

function functionName(value) {
  return typeof value === "string" && namePattern.test(value);
}

function validId(value) {
  return typeof value === "string" && idPattern.test(value);
}

function argumentsObject(value) {
  if (typeof value !== "string") return false;
  try { return object(JSON.parse(value)); }
  catch { return false; }
}

function validFunctionCall(value) {
  return only(value, ["name", "arguments"]) &&
    functionName(value.name) && argumentsObject(value.arguments);
}

function validCall(call) {
  return only(call, ["id", "type", "function"]) && call.type === "function" &&
    validId(call.id) && validFunctionCall(call.function);
}

export function normalizeTools(input, invalid) {
  const legacy = input.functions !== undefined || input.function_call !== undefined;
  if (legacy && toolFields.slice(0, 3).some((key) => input[key] !== undefined))
    invalid("functions", "Use tools or legacy functions, not both");

  const definitionField = legacy ? "functions" : "tools";
  const definitions = input[definitionField];
  const names = new Set();
  let tools;
  if (definitions !== undefined) {
    if (!Array.isArray(definitions) || !definitions.length || definitions.length > 128)
      invalid(definitionField, "Send between 1 and 128 function definitions");
    tools = definitions.map((definition) => {
      if (!legacy && (!only(definition, ["type", "function"]) || definition.type !== "function"))
        invalid(definitionField, "Only client-executed function tools are supported");
      const fn = legacy ? definition : definition.function;
      if (!only(fn, ["name", "description", "parameters", "strict"]) ||
          !functionName(fn.name) || names.has(fn.name) ||
          (fn.description !== undefined && typeof fn.description !== "string") ||
          (fn.parameters !== undefined && !object(fn.parameters)) ||
          (fn.strict !== undefined && fn.strict !== false && fn.strict !== null))
        invalid(definitionField, "Invalid, duplicate, or unsupported function definition");
      names.add(fn.name);
      const { name, description, parameters } = fn;
      return { type: "function", function: { name, description, parameters } };
    });
  }

  const choiceField = legacy ? "function_call" : "tool_choice";
  let choice = input[choiceField];
  if (choice !== undefined) {
    if (legacy && !["none", "auto"].includes(choice)) {
      if (!only(choice, ["name"])) invalid(choiceField, "Select none, auto, or a declared function");
      choice = { type: "function", function: { name: choice.name } };
    }
    if (!["none", "auto", "required"].includes(choice) &&
        !(only(choice, ["type", "function"]) && choice.type === "function" &&
          only(choice.function, ["name"]) && names.has(choice.function.name)))
      invalid(choiceField, "Select none, auto, a supported mode, or a declared function");
    if (!tools && choice !== "none") invalid(choiceField, "Declare the functions before selecting a tool");
  }

  const parallel = input.parallel_tool_calls;
  if (parallel !== undefined && (typeof parallel !== "boolean" || !tools))
    invalid("parallel_tool_calls", "parallel_tool_calls requires tools and a boolean value");
  if (parallel === true) invalid("parallel_tool_calls", "Parallel tool calls are unsupported");
  return { tools, names, choice, legacy };
}

export function validToolResult(message) {
  return only(message, ["role", "tool_call_id", "content"]) &&
    message.role === "tool" && validId(message.tool_call_id) && typeof message.content === "string";
}

export function normalizeToolHistory(messages, legacy, normalizeText, invalid) {
  const seen = new Set();
  const pending = new Map();
  let hasToolHistory = false;
  const normalized = messages.map((message, index) => {
    if (message?.role === "tool" || message?.role === "function") {
      const old = legacy && message.role === "function";
      const id = old ? pending.keys().next().value : message.tool_call_id;
      const valid = old
        ? only(message, ["role", "name", "content"]) && typeof message.content === "string" &&
          pending.get(id) === message.name
        : validToolResult(message);
      if (!valid || !pending.has(id))
        invalid("messages", "Tool results must match a pending tool call exactly once");
      pending.delete(id);
      return { role: "tool", tool_call_id: id, content: message.content };
    }
    if (pending.size) invalid("messages", "Provide every pending tool result before continuing the conversation");
    if (message?.role === "assistant" && (message.tool_calls !== undefined || message.function_call !== undefined)) {
      const old = legacy && message.function_call !== undefined;
      const fields = old ? ["role", "content", "function_call"] : ["role", "content", "tool_calls"];
      const calls = old
        ? [{ id: "call_legacy_" + index, type: "function", function: message.function_call }]
        : message.tool_calls;
      if (!only(message, fields) || (message.content != null && typeof message.content !== "string") ||
          !Array.isArray(calls) || !calls.length || !calls.every(validCall))
        invalid("messages", "Invalid assistant tool calls");
      for (const call of calls) {
        if (seen.has(call.id)) invalid("messages", "Duplicate tool call ID");
        seen.add(call.id);
        pending.set(call.id, call.function.name);
      }
      hasToolHistory = true;
      return { role: "assistant", content: message.content ?? null, tool_calls: calls };
    }
    return normalizeText(message);
  });
  if (pending.size) invalid("messages", "Provide every pending tool result before continuing the conversation");
  return { messages: normalized, hasToolHistory };
}

export function readToolCalls(message, finishReason, config, label) {
  const calls = message?.tool_calls;
  const forced = config?.choice === "required" || object(config?.choice);
  if ((calls == null || (Array.isArray(calls) && !calls.length)) &&
      finishReason !== "tool_calls" && !forced) return undefined;
  if (!config?.tools || config.choice === "none" || !Array.isArray(calls) ||
      !calls.length || calls.length > (config.maxCalls ?? 1) || !calls.every(validCall) ||
      new Set(calls.map(({ id }) => id)).size !== calls.length ||
      calls.some(({ function: fn }) =>
        !config.names.has(fn.name) || (object(config.choice) && config.choice.function.name !== fn.name))) {
    throw Object.assign(new Error("Invalid " + label + " tool call response"), { status: 502 });
  }
  return calls;
}


export function toolDeltaAccumulator(config, label) {
  const calls = [];
  let bytes = 0;
  const fail = () => {
    throw Object.assign(new Error("Invalid " + label + " tool call stream"), { status: 502 });
  };

  return {
    append(deltas) {
      if (!config?.tools || config.choice === "none" || !Array.isArray(deltas) || !deltas.length) fail();
      const output = deltas.map((delta) => {
        if (!object(delta)) fail();
        const { index, id, type, function: fn = {} } = delta;
        if (!Number.isInteger(index) || index < 0 || index > calls.length ||
            index >= (config.maxCalls ?? 1) || (type != null && type !== "function") ||
            (id != null && !validId(id)) || !object(fn) ||
            (fn.name != null && typeof fn.name !== "string") ||
            (fn.arguments != null && typeof fn.arguments !== "string")) fail();
        const current = calls[index];
        if ((!current && (!id || type !== "function")) || (current && id != null)) fail();
        const call = current ?? { id, type, function: { name: "", arguments: "" } };
        if (!current) calls.push(call);
        if (fn.name) {
          call.function.name += fn.name;
          if (!functionName(call.function.name)) fail();
        }
        if (fn.arguments != null) {
          bytes += Buffer.byteLength(fn.arguments);
          if (bytes > 262144) fail();
          call.function.arguments += fn.arguments;
        }
        return {
          index, ...(id != null && { id }), ...(type != null && { type }),
          function: {
            ...(fn.name && { name: fn.name }),
            ...(fn.arguments != null && { arguments: fn.arguments }),
          },
        };
      });
      return config.legacy ? { function_call: output[0].function } : { tool_calls: output };
    },
    finish(reason, done) {
      if (calls.length && (!done || reason !== "tool_calls")) fail();
      return readToolCalls({ tool_calls: calls }, reason, config, label);
    },
  };
}
