import Link from "next/link";
import { providers as providerConfig } from "../../lib/provider-config";
import { credentialStorageReady, providerCredentialStatus } from "../../lib/provider-credentials";
import CredentialSetup from "./credential-setup";
import { Activity, ArrowRight, Gauge, Route, Server } from "lucide-react";
import RoutingForm from "./routing-form";
import { chatModels } from "../../lib/model-pool";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { defaultWorkspaceId } from "../../lib/workspaces";
import { pool } from "../../lib/db";
import { isAdmin, sessionCookie } from "../../lib/admin";
import Dashboard from "../dashboard";
export const dynamic = "force-dynamic";
export const metadata = { title: "Providers" };

async function save(_, form) {
  "use server";
  if (!await isAdmin((await cookies()).get(sessionCookie)?.value))
    throw new Error("Sign in required");
  const preferred = form.get("preferred"),
    mode = form.get("mode");
  const model = form.get("model");
  const selection = [...new Set(form.getAll("selection"))];
  const allowed = chatModels.map((m) => m.id);
  if (
    !Object.hasOwn(providerConfig, preferred) ||
    !["all", "single", "selected"].includes(mode) ||
    (mode === "selected" &&
      (!selection.length || selection.some((id) => !allowed.includes(id))))
  )
    return { ok: false, message: "Choose an eligible NVIDIA model before saving." };
  const { rows: [current] } = await pool.query(
    "SELECT preferred,nvidia_model,disabled_providers FROM inference_settings WHERE workspace_id=$1",
    [defaultWorkspaceId],
  );
  if (mode === "single" && (!model || (!allowed.includes(model) && model !== current.nvidia_model)))
    return { ok: false, message: "Choose an eligible NVIDIA model before saving." };
  const credentials = await providerCredentialStatus(pool);
  if (preferred !== current.preferred &&
      (!credentialStorageReady() || !credentials.has(preferred) || current.disabled_providers.includes(preferred)))
    return { ok: false, message: "Connect and enable the primary provider before saving." };
  await pool.query(
    `UPDATE inference_settings SET preferred=$1, nvidia_model=coalesce($2,nvidia_model),
      fallback=$3, nvidia_mode=$4, nvidia_selection=coalesce($5::text[],nvidia_selection),
      nvidia_cursor=CASE WHEN nvidia_mode <> $4
        OR nvidia_model <> coalesce($2,nvidia_model)
        OR nvidia_selection <> coalesce($5::text[],nvidia_selection)
        THEN 0 ELSE nvidia_cursor END,
      prioritize_fast_chat=$6 WHERE workspace_id=$7`,
    [
      preferred,
      mode === "single" ? model : null,
      form.has("fallback"),
      mode,
      mode === "selected" ? selection : null,
      form.has("prioritize_fast_chat"),
      defaultWorkspaceId,
    ],
  );
  revalidatePath("/providers");
  return { ok: true, message: "Routing saved." };
}
export default async function Providers() {
  const [{ rows: [s] }, credentials] = await Promise.all([
    pool.query("SELECT * FROM inference_settings WHERE workspace_id=$1", [defaultWorkspaceId]),
    providerCredentialStatus(pool),
  ]);
  const storageReady = credentialStorageReady();
  const providers = Object.entries(providerConfig).map(([id, info]) => ({
    id,
    name: info.name,
    subtitle: info.subtitle,
    requiresAccountId: Boolean(info.requiresAccountId),
    accountId: credentials.get(id)?.account_id,
    disabled: s.disabled_providers.includes(id),
    configured: storageReady && credentials.has(id),
    verifiedAt: credentials.get(id)?.verified_at
      ? credentials.get(id).verified_at.toISOString().slice(0, 16).replace("T", " ") + " UTC"
      : null,
  }));

  const connected = providers.filter((provider) => provider.configured && !provider.disabled).length;
  const primary = providerConfig[s.preferred];

  return (
    <Dashboard
      section="Providers"
      title="Providers"
      action={<div className="providers-links">
        <Link className="secondary" href="/providers/health">
          <Activity size={16} aria-hidden="true" /> Provider health
        </Link>
        <Link className="secondary" href="/providers/health/models">
          <Gauge size={16} aria-hidden="true" /> Fastest models
        </Link>
      </div>}
      description="Connect inference services and control how requests are routed."
    >
      <div className="providers-workspace">
        <div className="providers-summary" aria-label="Saved workspace settings">
          <a href="#provider-credentials">
            <Server size={19} aria-hidden="true" />
            <span><small>Available providers</small><strong>{connected} of {providers.length}</strong></span>
            <ArrowRight size={15} aria-hidden="true" />
          </a>
          <div><Route size={19} aria-hidden="true" />
            <span><small>Primary provider</small><strong>{primary.name}</strong></span>
          </div>
          <div><Activity size={19} aria-hidden="true" />
            <span><small>Automatic fallback</small><strong>{s.fallback ? "On" : "Off"}</strong></span>
          </div>
        </div>
        <div className="providers-workspace-grid">
          <CredentialSetup providers={providers} storageReady={storageReady} />
          <RoutingForm action={save} providers={providers} settings={{
            preferred: s.preferred,
            fallback: s.fallback,
            prioritize_fast_chat: s.prioritize_fast_chat,
            nvidia_mode: s.nvidia_mode,
            nvidia_model: s.nvidia_model,
            nvidia_selection: s.nvidia_selection,
          }} />
        </div>
      </div>
    </Dashboard>
  );
}
