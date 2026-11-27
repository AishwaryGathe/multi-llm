import { chatWaitError, maxChatAttempts, timeChatAttempt } from "./chat-timing.js";
import { modelsForRequest } from "./model-pool.js";
import { modelPerformance, prioritizeModels } from "./model-performance.js";
import { capabilityMismatch } from "./model-capabilities.js";
import { hostedChat } from "./hosted-chat.js";
import { decryptProviderKey, storedProviderCredentials } from "./provider-credentials.js";
import { observeGroqQuota, providerQuotaBlock, quotaScope, reserveProviderQuota, settleProviderQuota } from "./provider-quota.js";
import { prioritizeQuality, qualityTaskForRequest } from "./quality-routing.js";
import { cachePartition, cacheRequest, findCacheEntry, storeCacheEntry } from "./semantic-cache.js";
import { generate } from "./space.js";

import { providers } from "./provider-config.js";
import { routeDeployments, workspaceRouting } from "./routing-models.js";

export async function routeInference(
  db, id, data, signal, selection, gemmaLock, routingModels, onDelta, chat, prioritizeProject = false, qualityPolicy, workspaceId, cachePolicy, audit,
) {
  const { rows: [workspace] } = await db.query("SELECT * FROM inference_settings WHERE workspace_id=$1", [workspaceId]);
  if (!workspace) throw Object.assign(new Error("Workspace routing is unavailable"), { status: 503 });
  const storedKeys = await storedProviderCredentials(db, workspaceId);
  const credentials = new Map();
  function credentialFor(provider) {
    if (!credentials.has(provider)) {
      const { encrypted_key, account_id } = storedKeys.get(provider);
      try {
        credentials.set(provider, {
          key: decryptProviderKey(provider, encrypted_key, workspaceId),
          accountId: account_id,
        });
      } catch {
        credentials.set(provider, null);
      }
    }
    return credentials.get(provider);
  }
  const baseOrder = routingModels ?? workspaceRouting(workspace, selection);
  const chatRequest = data[2];
  const cache = cachePolicy && cacheRequest(chatRequest, cachePolicy, cachePolicy.projectId,
    workspaceId, workspace, baseOrder, qualityPolicy, prioritizeProject);
  const quotaTokens = (chatRequest?.contextInput ?? Buffer.byteLength(data[0]) + 32) + data[1];
  if (chatRequest) {
    const candidates = routeDeployments(baseOrder);
    const mismatches = candidates.map((deployment) => capabilityMismatch(chatRequest, deployment));
    if ((chatRequest.model || mismatches.length) && mismatches.every(Boolean)) {
      const field = mismatches.find(({ field }) => field !== "model")?.field ?? "model";
      const message = {
        model: "Unknown model",
        messages: "No permitted deployment supports this message history",
        tools: "No permitted deployment supports function tools",
        response_format: "No permitted deployment supports this JSON response format",
        [chatRequest.tokenField]: "No permitted deployment supports this output allowance or context size",
      }[field];
      throw Object.assign(new Error(message), { status: 400, param: field });
    }
  }
  const trafficKind = chat ? "console_chat" : onDelta ? "product_stream" : "product_completion";
  let priority = [];
  const prioritizeChat = chat && workspace.prioritize_fast_chat &&
    (!selection || selection.provider === "auto");
  const qualityEnabled = qualityPolicy && routingModels && !onDelta && !chatRequest?.model &&
    qualityPolicy.taskClass === qualityTaskForRequest(chatRequest);
  if (prioritizeChat || prioritizeProject || qualityEnabled) {
    const { rows: cooldowns } = await db.query(
      "SELECT provider, model FROM provider_cooldowns WHERE workspace_id=$1 AND until_at > now()", [workspaceId],
    );
    const cooling = new Set(cooldowns.map(({ provider, model }) => provider + ":" + model));
    const available = routeDeployments(baseOrder.filter(({ provider }) =>
      !workspace.disabled_providers.includes(provider) && storedKeys.has(provider)))
      .filter((deployment) => !capabilityMismatch(chatRequest, deployment) &&
        !cooling.has(deployment.provider + ":*") &&
        !cooling.has(deployment.provider + ":" + deployment.model));
    const candidates = [];
    for (const deployment of available) {
      const { provider, model } = deployment;
      if (qualityEnabled && !credentialFor(provider)) continue;
      const scope = quotaScope(provider, storedKeys.get(provider).encrypted_key, model, workspaceId);
      if (!scope || !await providerQuotaBlock(db, scope, quotaTokens)) candidates.push(deployment);
    }
    if (candidates.length > 1) {
      if (qualityEnabled) {
        const promoted = await prioritizeQuality(db, candidates, qualityPolicy);
        if (promoted) priority = [promoted];
      } else {
        priority = prioritizeModels(candidates, await modelPerformance(db, trafficKind, workspaceId));
      }
    }
  }
  const promoted = new Map();
  for (const { provider, model } of priority) {
    if (!promoted.has(provider)) promoted.set(provider, new Set());
    promoted.get(provider).add(model);
  }
  const order = [...priority, ...baseOrder.filter(({ provider, model }) =>
    !model || !promoted.get(provider)?.has(model),
  )];
  const timedFallback = chat && (!selection || selection.provider === "auto") && workspace.fallback;
  let upstreamAttempts = 0;
  let timedOut = false;
  let progress;
  let firstText = null;
  let attemptNo = audit?.attemptOffset ?? 0;
  const updateCall = audit?.updateCall ?? ((sql, params) => db.query(sql, params));

  async function record(provider, model, outcome, reason = null) {
    const number = ++attemptNo;
    await db.query(
      `INSERT INTO call_attempts (call_id,attempt_no,provider,model,outcome,reason,traffic_kind)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, number, provider, model ?? null, outcome, reason, trafficKind],
    );
    return number;
  }
  async function finishAttempt(number, outcome, reason = null, error) {
    await db.query(
      `UPDATE call_attempts SET outcome=$3,reason=$4,rate_limited=$5,
         duration_ms=round(extract(epoch FROM clock_timestamp()-started_at)*1000),
         first_text_ms=$6,timeout_kind=$7,client_cancelled=$8
       WHERE call_id=$1 AND attempt_no=$2`,
      [id, number, outcome, reason, Boolean(error?.rateLimited), firstText, error?.timeoutKind ?? null,
        signal.aborted && signal.reason?.name !== "TimeoutError"],
    );
  }
  let lastError;
  const notes = [];
  routes: for (let routeIndex = 0; routeIndex < order.length; routeIndex++) {
    const { provider, model: pinnedModel, settings, resumeModels } = order[routeIndex];
    signal.throwIfAborted();

    const unavailable = workspace.disabled_providers.includes(provider)
      ? "disabled by admin"
      : !storedKeys.has(provider)
        ? "credentials missing"
        : null;
    if (unavailable) {
      notes.push(provider + " " + unavailable);
      await record(provider, pinnedModel, "skipped", unavailable);
      continue;
    }
    const credential = credentialFor(provider);
    if (!credential) {
      notes.push(provider + " key could not be decrypted");
      await record(provider, pinnedModel, "skipped", "key could not be decrypted");
      continue;
    }
    const shared = await db.query(
      "SELECT 1 FROM provider_cooldowns WHERE workspace_id=$1 AND provider=$2 AND model='*' AND until_at>now()",
      [workspaceId, provider],
    );
    if (shared.rowCount) {
      notes.push(provider + " account cooldown");
      await record(provider, pinnedModel, "skipped", "account cooldown");
      continue;
    }
    const models = resumeModels ?? (pinnedModel
      ? [pinnedModel]
      : (provider === "nvidia" ? await modelsForRequest(db, settings) : providers[provider].models)
        .filter((model) => !promoted.get(provider)?.has(model)));
    if (!models.length && !promoted.has(provider))
      await record(provider, null, "skipped", "no eligible models");
    for (const [modelIndex, model] of models.entries()) {
      if (chat && performance.now() >= chat.firstTextDeadline) {
        timedOut = true;
        break routes;
      }
      if (chat && upstreamAttempts >= maxChatAttempts) break routes;
      signal.throwIfAborted();
      const mismatch = capabilityMismatch(chatRequest, { provider, model });
      if (mismatch) {
        const reason = mismatch.code;
        notes.push(model + ": " + reason);
        await record(provider, model, "skipped", reason);
        continue;
      }
      const { rows: [availability] } = await db.query(
        `SELECT EXISTS (
           SELECT 1 FROM provider_cooldowns WHERE provider=$1 AND model=$2 AND workspace_id=$4 AND until_at>now()
         ) AS quota_cooldown, CASE WHEN $3 THEN (
           SELECT count(*) >= 2 FROM call_attempts
           WHERE provider=$1 AND model=$2 AND timeout_kind='first_text'
             AND started_at > now()-interval '5 minutes'
             AND EXISTS (SELECT 1 FROM calls WHERE id=call_id AND workspace_id=$4)
         ) ELSE false END AS latency_cooldown`,
        [provider, model, Boolean(timedFallback), workspaceId],
      );
      if (availability.quota_cooldown || availability.latency_cooldown) {
        const reason = availability.quota_cooldown ? "model cooldown" : "repeated first-text timeouts";
        notes.push(model + ": " + reason);
        await record(provider, model, "skipped", reason);
        continue;
      }
      const partition = cache && cachePartition(cache, provider, model, storedKeys.get(provider).encrypted_key);
      if (partition) {
        const content = await findCacheEntry(db, cache, partition);
        if (content !== undefined) {
          signal.throwIfAborted();
          await updateCall(
            "UPDATE calls SET provider=$2,served_model=$3,routing_note='semantic_cache_hit' WHERE id=$1",
            [id, provider, model],
          );
          return { provider, model, content, finishReason: "stop", input: 0, output: 0, estimated: false, cacheHit: true };
        }
      }
      if (provider === "gemma" && !(await gemmaLock.lockGemma())) {
        const error = Object.assign(
          new Error("Gemma generation in progress. Try again shortly."),
          { status: 503 },
        );
        await record(provider, model, "skipped", "Gemma is busy");
        if (!routingModels && !timedFallback) throw error;
        lastError = error;
        notes.push(model + ": " + error.message);
        continue;
      }
      const scope = quotaScope(provider, storedKeys.get(provider).encrypted_key, model, workspaceId);
      let reservation;
      let submitted = false;
      let observations = [];
      let attempt;
      let timing;
      firstText = null;
      try {
        if (progress && chat.onProgress) {
          await chat.onProgress({ id, model: progress, nextModel: model });
          progress = null;
        }
        if (chat && performance.now() >= chat.firstTextDeadline) throw chatWaitError();
        if (scope) {
          reservation = await reserveProviderQuota(db, scope, quotaTokens);
          if (reservation.reason) {
            notes.push(model + ": " + reservation.reason);
            await record(provider, model, "skipped", reservation.reason);
            continue;
          }
        }
        signal.throwIfAborted();
        attempt = await record(provider, model, "pending");
        await updateCall(
          "UPDATE calls SET provider=$2,served_model=$3,submitted=true,routing_note=$4 WHERE id=$1",
          [id, provider, model, notes.join("; ") || null],
        );
        upstreamAttempts++;
        const attemptStarted = performance.now();
        timing = chat && timeChatAttempt(signal, chat.firstTextDeadline);
        const attemptSignal = timing ? timing.signal : signal;
        let leading = "";
        const emit = onDelta && (async (content) => {
          attemptSignal.throwIfAborted();
          if (typeof content !== "string") {
            firstText ??= Math.round(performance.now() - attemptStarted);
            timing?.textReceived();
            if (leading) await onDelta({ id, provider, model }, leading);
            leading = "";
            await onDelta({ id, provider, model }, content);
            return;
          }
          if (firstText === null && !content.trim()) {
            leading += content;
            return;
          }
          if (content.trim()) {
            firstText ??= Math.round(performance.now() - attemptStarted);
            timing?.textReceived();
          }
          await onDelta({ id, provider, model }, leading + content);
          leading = "";
        });
        attemptSignal.throwIfAborted();
        submitted = true;
        const result = provider === "gemma"
          ? await generate(data.slice(0, 2), attemptSignal, emit, credential.key)
          : await hostedChat(provider, credential, data, model, attemptSignal, emit, scope
            ? (headers) => { observations = observeGroqQuota(headers); } : undefined);
        attemptSignal.throwIfAborted();
        if (firstText === null && result.content?.trim() && !result.toolCalls && !result.functionCall) {
          if (emit) await emit(result.content);
          else firstText = Math.round(performance.now() - attemptStarted);
        }
        timing?.stop();
        if (partition) await storeCacheEntry(db, cache, partition, result);
        await finishAttempt(attempt, "succeeded");
        return { ...result, provider, model };
      } catch (cause) {
        timing?.stop();
        const e = !signal.aborted && timing?.timeout.aborted ? timing.timeout.reason : cause;
        if (attempt) {
          const reason = signal.aborted ? "request cancelled or timed out" :
            e.status ? e.message : "upstream connection or response error";
          await finishAttempt(attempt, "failed", reason, e);
        }
        if (e.timeoutKind === "first_text" && timedFallback && firstText === null && !signal.aborted) {
          timedOut = true;
          lastError = e;
          progress = model;
          notes.push(model + ": " + e.message);
          // Give another provider a chance before trying more models from a slow pool.
          if (modelIndex + 1 < models.length && routeIndex + 1 < order.length) {
            order.push({ provider, settings, resumeModels: models.slice(modelIndex + 1) });
            break;
          }
          continue;
        }
        if (!e.quota || signal.aborted || firstText !== null) throw e;
        lastError = e;
        notes.push(model + ": " + e.message);
        await db.query(
          `INSERT INTO provider_cooldowns(provider,model,until_at,workspace_id) VALUES($1,$2,now()+$3*interval '1 second',$4)
        ON CONFLICT(workspace_id,provider,model) DO UPDATE SET until_at=GREATEST(provider_cooldowns.until_at,excluded.until_at)`,
          [provider, e.account ? "*" : model, e.retrySeconds || 60, workspaceId],
        );
        if (e.account) break;
      } finally {
        timing?.stop();
        if (reservation?.id) await settleProviderQuota(db, scope, reservation.id, observations, submitted);
        if (provider === "gemma") await gemmaLock.unlockGemma();
      }
    }
  }
  await updateCall("UPDATE calls SET routing_note=$2 WHERE id=$1", [
    id,
    notes.join("; "),
  ]);
  throw (
    (timedOut ? chatWaitError() : lastError) ||
    Object.assign(new Error("No available provider: " + notes.join("; ")), {
      status: 503,
    })
  );
}
