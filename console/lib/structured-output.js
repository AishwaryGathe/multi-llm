import Ajv from "ajv";
import { completionFinishReason } from "./stream-response.js";

const validator = new Ajv({ strict: true, ownProperties: true });
const namePattern = /^[A-Za-z0-9_-]{1,64}$/;
const comparableTypes = {
  string: (value) => typeof value === "string",
  number: Number.isFinite,
  integer: Number.isInteger,
  boolean: (value) => typeof value === "boolean",
  null: (value) => value === null,
};

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function only(value, keys) {
  return object(value) && Object.keys(value).every((key) => keys.includes(key));
}

function checkSchema(schema, strict, invalid) {
  let nodes = 0;

  function visit(node, depth) {
    if (++nodes > 128 || depth > 8) invalid("Schema exceeds the nesting or node limit");
    if (!object(node) || (node.description !== undefined && typeof node.description !== "string"))
      invalid("Invalid schema node");

    if (node.anyOf !== undefined) {
      if (!only(node, ["anyOf", "description"]) ||
          !Array.isArray(node.anyOf) || !node.anyOf.length || node.anyOf.length > 16)
        invalid("anyOf must contain 1 to 16 schema branches");
      for (const child of node.anyOf) visit(child, depth + 1);
    } else if (node.type === "object") {
      if (!only(node, ["type", "description", "properties", "required", "additionalProperties"]) ||
          !object(node.properties) || Object.hasOwn(node.properties, "__proto__") ||
          (node.additionalProperties !== undefined && typeof node.additionalProperties !== "boolean"))
        invalid("Invalid object schema or unsupported keyword");
      const properties = Object.keys(node.properties);
      const required = node.required ?? [];
      if (!Array.isArray(required) || new Set(required).size !== required.length ||
          !required.every((key) => typeof key === "string" && Object.hasOwn(node.properties, key)))
        invalid("required must name distinct declared properties");
      if (strict && (node.additionalProperties !== false || required.length !== properties.length))
        invalid("Strict object schemas must require every property and set additionalProperties to false");
      for (const key of properties) visit(node.properties[key], depth + 1);
    } else if (node.type === "array") {
      if (!only(node, ["type", "description", "items"])) invalid("Unsupported array schema keyword");
      visit(node.items, depth + 1);
    } else {
      if (typeof node.type !== "string" || !Object.hasOwn(comparableTypes, node.type) || !only(node, ["type", "description", "enum"]))
        invalid("Unsupported schema type or keyword");
      if (node.enum !== undefined && (!Array.isArray(node.enum) || !node.enum.length ||
          !node.enum.every(comparableTypes[node.type]))) invalid("enum values must match the declared type");
    }
  }

  if (schema?.type !== "object") invalid("The root schema must be an object");
  visit(schema, 1);
}

export function normalizeResponseFormat(format) {
  if (format === undefined) return;
  const invalid = (message) => {
    throw Object.assign(new Error(message), { status: 400, param: "response_format" });
  };
  if ((format?.type === "text" || format?.type === "json_object") && only(format, ["type"]))
    return format.type === "text" ? undefined : { format, feature: "json_object" };
  if (format?.type !== "json_schema" || !only(format, ["type", "json_schema"]))
    invalid("Select text, json_object, or json_schema");

  const { json_schema: config } = format;
  if (!only(config, ["name", "schema", "strict", "description"]) ||
      typeof config.name !== "string" || !namePattern.test(config.name) ||
      (config.strict !== undefined && typeof config.strict !== "boolean") ||
      (config.description !== undefined && typeof config.description !== "string"))
    invalid("Invalid json_schema name or options");

  const strict = config.strict === true;
  checkSchema(config.schema, strict, invalid);
  if (Buffer.byteLength(JSON.stringify(format)) > 16384) invalid("Response format exceeds 16 KiB");
  let validate;
  try {
    validate = validator.compile(config.schema);
  } catch {
    invalid("Invalid or unsupported JSON Schema");
  } finally {
    validator.removeSchema(config.schema);
  }
  return { format, feature: strict ? "strict_json_schema" : "json_schema", validate };
}

export function verifyStructuredOutput(structured, message, reason) {
  function fail(publicCode, text) {
    throw Object.assign(new Error(text), { status: 502, publicCode });
  }

  const finish = completionFinishReason(reason);
  if (message?.refusal || finish === "content_filter")
    fail("structured_output_refused", "Provider refused to produce structured output");
  if (finish === "length")
    fail("structured_output_truncated", "Structured output was truncated");
  if (typeof message?.content !== "string")
    fail("invalid_structured_output", "Provider returned invalid structured output");
  let value;
  try {
    value = JSON.parse(message.content);
  } catch {
    fail("invalid_structured_output", "Provider returned invalid JSON");
  }
  if (!object(value) || (structured.validate && !structured.validate(value)))
    fail("invalid_structured_output", "Provider output does not match the requested JSON format");
}
