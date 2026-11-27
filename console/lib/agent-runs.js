import { createHash } from "node:crypto";
import { agentToolDefinitions, invokeAgentTool, isAgentTool } from "./agent-tools.js";
import { invokeMcpTool, isMcpToolName, loadMcpTool } from "./mcp-tools.js";
import { normalizeChatRequest } from "./chat-request.js";
import { rejectCall, runInference } from "./inference.js";
import { completionBody } from "./stream-response.js";

const leaseSeconds = 20;

function invalid(message, param) {
  throw Object.assign(new Error(message), { status: 400, param });
}

export function agentRunInput(input) {
  if (Object.keys(input).some((key) => !["prompt", "model", "tools", "max_steps", "max_tokens", "timeout_ms", "tool_timeout_ms"].includes(key)))
    invalid("Unsupported run field");
  const { prompt, model = "auto", tools = [],
    max_steps = 4, max_tokens = 4096, timeout_ms = 60000, tool_timeout_ms = 1000 } = input;
  if (typeof prompt !== "string" || !prompt.trim() || Buffer.byteLength(prompt) > 8192)
    invalid("Send a nonempty prompt of at most 8 KiB", "prompt");
  if (typeof model !== "string" || !model.trim() || model.length > 200)
    invalid("Invalid model", "model");
  if (!Array.isArray(tools) || tools.length > 8 || tools.some((name) => !isAgentTool(name) && !isMcpToolName(name)) || new Set(tools).size !== tools.length)
    invalid("Choose up to eight distinct approved tools", "tools");
  for (const [field, value, maximum] of [
    ["max_steps", max_steps, 8], ["max_tokens", max_tokens, 32768],
    ["timeout_ms", timeout_ms, 120000], ["tool_timeout_ms", tool_timeout_ms, 5000],
  ]) {
    if (!Number.isInteger(value) || value < 1 || value > maximum)
      invalid("Run budget exceeds allowed bounds", field);
  }
  return { prompt, model, tools, max_steps, max_tokens, timeout_ms, tool_timeout_ms };
}

async function resolveAgentTools(db, workspaceId, names) {
  const definitions = [];
  const connectors = new Map();
  for (const name of names) {
    if (isAgentTool(name)) definitions.push(...agentToolDefinitions([name]));
    else {
      const tool = await loadMcpTool(db, workspaceId, name);
      if (!tool) return null;
      connectors.set(name, tool);
      definitions.push({ type: "function", function: {
        name, description: tool.rule.description, parameters: tool.rule.parameters,
      } });
    }
  }
  return { definitions, connectors };
}

async function transaction(pool, work) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

async function event(db, id, kind, data = {}) {
  await db.query(
    `WITH next AS (UPDATE agent_runs SET event_seq=event_seq+1 WHERE id=$1 RETURNING event_seq)
     INSERT INTO agent_run_events(run_id,sequence,kind,data) SELECT $1,event_seq,$2,$3 FROM next`,
    [id, kind, data],
  );
}

export function createAgentRun(pool, actor, key, input) {
  const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  return transaction(pool, async (db) => {
    let { rows: [row] } = await db.query(
      `INSERT INTO agent_runs(workspace_id,project_id,key_id,idempotency_key,request_hash,input,deadline_at)
       VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()+$7*interval '1 millisecond')
       ON CONFLICT (project_id,idempotency_key) DO NOTHING
       RETURNING id,request_hash`,
      [actor.workspace_id, actor.project_id, actor.id, key, hash, input, input.timeout_ms],
    );
    if (row) {
      if (!await resolveAgentTools(db, actor.workspace_id, input.tools))
        invalid("One or more tools are unavailable in this workspace", "tools");
      await event(db, row.id, "queued");
    }
    else {
      ({ rows: [row] } = await db.query(
        `SELECT id,request_hash FROM agent_runs WHERE workspace_id=$1 AND project_id=$2 AND idempotency_key=$3`,
        [actor.workspace_id, actor.project_id, key],
      ));
    }
    return row?.request_hash === hash ? { id: row.id } : null;
  });
}

export function claimAgentRun(pool) {
  return transaction(pool, async (db) => {
    const { rows: [run] } = await db.query(
      `WITH next AS (
         SELECT id FROM agent_runs
         WHERE state='queued' OR (state='running' AND lease_expires_at<=clock_timestamp())
         ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
       )
       UPDATE agent_runs r SET state='running',lease_epoch=lease_epoch+1,
         lease_expires_at=clock_timestamp()+$1*interval '1 second'
       FROM next WHERE r.id=next.id RETURNING r.*`, [leaseSeconds],
    );
    if (run) await event(db, run.id, "claimed", { epoch: run.lease_epoch });
    return run;
  });
}

function checkpoint(pool, run, work) {
  return transaction(pool, async (db) => {
    const { rowCount } = await db.query(
      `SELECT 1 FROM agent_runs WHERE id=$1 AND lease_epoch=$2 AND state='running'
       AND lease_expires_at>clock_timestamp() FOR UPDATE`,
      [run.id, run.lease_epoch],
    );
    if (!rowCount) throw Object.assign(new Error("Run lease lost"), { code: "lease_lost" });
    return work(db);
  });
}

function finish(pool, run, state, code, result = null) {
  return checkpoint(pool, run, async (db) => {
    await db.query(
      "UPDATE agent_runs SET state=$2,error_code=$3,result=$4,lease_expires_at=NULL WHERE id=$1",
      [run.id, state, code, result],
    );
    await event(db, run.id, state, code ? { code } : {});
  });
}

async function infer(run, data, signal) {
  return runInference("product", async (db, id) => {
    const { rowCount } = await db.query(
      `UPDATE calls SET project_id=$2,workspace_id=$3,key_id=$4 WHERE id=$1 AND EXISTS (
         SELECT 1 FROM api_keys WHERE id=$4 AND project_id=$2 AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at>clock_timestamp())
       )`, [id, run.project_id, run.workspace_id, run.key_id],
    );
    if (!rowCount) rejectCall(401, "Run product key is no longer active");
    return { data, projectId: run.project_id, workspaceId: run.workspace_id, stream: false };
  }, signal);
}

export async function workAgentRun(pool, mcp) {
  const run = await claimAgentRun(pool);
  if (!run) return false;
  const controller = new AbortController();
  let renewal = Promise.resolve();
  const heartbeat = setInterval(() => {
    renewal = renewal.then(async () => {
      if (controller.signal.aborted) return;
      const { rowCount } = await pool.query(
        `UPDATE agent_runs SET lease_expires_at=clock_timestamp()+$3*interval '1 second'
         WHERE id=$1 AND lease_epoch=$2 AND state='running' AND lease_expires_at>clock_timestamp()`,
        [run.id, run.lease_epoch, leaseSeconds],
      );
      if (!rowCount) controller.abort();
    }).catch(() => controller.abort());
  }, 5000);
  const { input } = run;
  const left = () => +run.deadline_at - Date.now();
  const fail = (code) => finish(pool, run, "failed", code);
  const history = run.history.length ? run.history : [{ role: "user", content: input.prompt }];
  try {
    const ambiguous = await checkpoint(pool, run, async (db) => (await db.query(
      "SELECT 1 FROM agent_tool_invocations WHERE run_id=$1 AND state='started' LIMIT 1", [run.id],
    )).rowCount);
    if (ambiguous) await fail("ambiguous_tool_execution");
    else {
      while (true) {
        if (left() <= 0) { await fail("wall_time_exhausted"); break; }
        if (run.steps >= input.max_steps) { await fail("step_budget_exhausted"); break; }
        const registry = await resolveAgentTools(pool, run.workspace_id, input.tools);
        if (!registry) { await fail("tool_not_allowed"); break; }
        const tools = registry.definitions.length ? registry.definitions : undefined;
        const { data } = normalizeChatRequest({
          model: input.model, messages: history, tools, max_completion_tokens: 1,
        });
        const inputBound = data[2].contextInput;
        const allowance = Math.min(256, input.max_tokens - run.tokens_used - inputBound);
        if (allowance < 1) { await fail("token_budget_exhausted"); break; }
        data[1] = data[2].maxTokens = allowance;
        run.steps++;
        run.tokens_used += allowance + inputBound;
        await checkpoint(pool, run, async (db) => {
          await db.query("UPDATE agent_runs SET steps=$2,tokens_used=$3 WHERE id=$1",
            [run.id, run.steps, run.tokens_used]);
          await event(db, run.id, "model_started", { step: run.steps });
        });
        const remainingMs = left();
        if (remainingMs <= 0) { await fail("wall_time_exhausted"); break; }
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(remainingMs)]);
        const outcome = await infer(run, data, signal);
        if (left() <= 0) { await fail("wall_time_exhausted"); break; }
        if (outcome.error) { await fail("inference_failed"); break; }
        if (outcome.result.input + outcome.result.output > inputBound + allowance) {
          await fail("token_budget_exhausted");
          break;
        }
        const completion = completionBody(outcome);
        const { message, finish_reason: reason } = completion.choices[0];
        if (!message.tool_calls) {
          if (reason === "stop") await finish(pool, run, "completed", null, completion);
          else await fail("incomplete_output");
          break;
        }
        const [call] = message.tool_calls;
        if (!input.tools.includes(call.function.name)) { await fail("tool_not_allowed"); break; }
        history.push(message);
        await checkpoint(pool, run, async (db) => {
          await db.query(
            "INSERT INTO agent_tool_invocations(run_id,step,tool_name,state) VALUES($1,$2,$3,'started')",
            [run.id, run.steps, call.function.name],
          );
          await event(db, run.id, "tool_started", { step: run.steps, name: call.function.name });
        });
        const toolDeadline = Math.min(left(), input.tool_timeout_ms);
        if (toolDeadline <= 0) { await fail("wall_time_exhausted"); break; }
        const started = performance.now();
        const toolSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(toolDeadline)]);
        let content;
        try {
          if (isAgentTool(call.function.name)) {
            content = invokeAgentTool(call.function.name, call.function.arguments, toolSignal);
          } else {
            const tool = await loadMcpTool(pool, run.workspace_id, call.function.name);
            if (!tool || JSON.stringify(tool) !== JSON.stringify(registry.connectors.get(call.function.name)))
              throw Object.assign(new Error("MCP approval changed during the model step"), { code: "tool_not_allowed" });
            content = await invokeMcpTool(tool, call.function.arguments, toolSignal, mcp);
          }
        } catch (error) {
          const code = ["ambiguous_tool_execution", "tool_not_allowed"].includes(error.code)
            ? error.code : "tool_failed";
          await fail(code);
          break;
        }
        if (performance.now() - started >= toolDeadline) { await fail("tool_time_exhausted"); break; }
        history.push({ role: "tool", tool_call_id: call.id, content });
        await checkpoint(pool, run, async (db) => {
          await db.query("UPDATE agent_tool_invocations SET state='completed' WHERE run_id=$1 AND step=$2",
            [run.id, run.steps]);
          await db.query("UPDATE agent_runs SET history=$2 WHERE id=$1", [run.id, JSON.stringify(history)]);
          await event(db, run.id, "tool_completed", { step: run.steps });
        });
      }
    }
  } catch (error) {
    if (error.code !== "lease_lost") {
      try { await fail("worker_failed"); }
      catch (failure) { if (failure.code !== "lease_lost") throw failure; }
    }
  } finally {
    clearInterval(heartbeat);
    await renewal;
  }
  return true;
}

const runStatusFields = "id,state,created_at,deadline_at,steps,tokens_used,result,error_code";
const ownedRun = "id=$1 AND workspace_id=$2 AND project_id=$3";
const terminalStates = new Set(["completed", "failed", "canceled"]);

export async function getAgentRun(db, id, workspaceId, projectId) {
  const { rows: [run] } = await db.query(
    `SELECT ${runStatusFields} FROM agent_runs WHERE ${ownedRun}`, [id, workspaceId, projectId],
  );
  return run;
}

export async function listAgentRunEvents(db, id, workspaceId, projectId, after, limit) {
  const { rows } = await db.query(
    `SELECT page.sequence,page.kind,page.data,page.created_at
     FROM agent_runs r
     LEFT JOIN LATERAL (
       SELECT sequence,kind,data,created_at FROM agent_run_events
       WHERE run_id=r.id AND sequence>$4::bigint ORDER BY sequence LIMIT $5
     ) page ON true
     WHERE ${ownedRun} ORDER BY page.sequence`,
    [id, workspaceId, projectId, after, limit + 1],
  );
  if (!rows.length) return;
  const events = rows[0].sequence === null ? [] : rows.slice(0, limit);
  return { events, next_cursor: events.at(-1)?.sequence ?? after, has_more: rows.length > limit };
}

export function cancelAgentRun(pool, id, workspaceId, projectId) {
  return transaction(pool, async (db) => {
    const args = [id, workspaceId, projectId];
    const { rows: [run] } = await db.query(
      `SELECT ${runStatusFields} FROM agent_runs WHERE ${ownedRun} FOR UPDATE`, args,
    );
    if (!run || terminalStates.has(run.state)) return run;

    const { rows: [canceled] } = await db.query(
      `UPDATE agent_runs SET state='canceled',lease_epoch=lease_epoch+1,
         lease_expires_at=NULL,error_code=NULL,result=NULL
       WHERE ${ownedRun} RETURNING ${runStatusFields}`, args,
    );
    await event(db, id, "canceled");
    return canceled;
  });
}
