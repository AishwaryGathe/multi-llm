"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Cloud, Cpu, KeyRound, Layers3, Network, Sparkles, Zap } from "lucide-react";

const icons = {
  gemma: Layers3, nvidia: Cpu, inception: Zap, groq: Zap,
  cloudflare: Cloud, openrouter: Network, gemini: Sparkles,
};

function CredentialForm({ provider, storageReady }) {
  const router = useRouter();
  const [pending, setPending] = useState(null);
  const [notice, setNotice] = useState(null);
  const Icon = icons[provider.id];
  const status = provider.disabled ? "Disabled" : provider.configured ? "Connected" : "Key needed";

  async function submit(event, operation) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = operation === "save" ? new FormData(form) : null;
    setPending(operation);
    setNotice(null);
    try {
      const response = await fetch("/providers/credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: provider.id, operation,
          key: fields?.get("key"),
          accountId: fields?.get("accountId"),
        }),
      });
      const { message } = await response.json();
      setNotice({ ok: response.ok, message });
      if (response.ok) {
        if (operation === "save") form.elements.namedItem("key").value = "";
        router.refresh();
      }
    } catch {
      setNotice({ ok: false, message: "Could not reach the console. Try again." });
    } finally {
      setPending(null);
    }
  }

  return (
    <details className="provider-connection">
      <summary>
        <span className="provider-symbol"><Icon size={18} aria-hidden="true" /></span>
        <span className="provider-connection-name">
          <strong>{provider.name}</strong>
          <small>{provider.subtitle}</small>
        </span>
        <span className="provider-state" data-state={status}>{status}</span>
        <span className="provider-connection-action">
          {provider.configured ? "Manage" : "Connect"} <ChevronDown size={15} aria-hidden="true" />
        </span>
      </summary>
      <div className="provider-connection-body">
        {provider.configured && (
          <div className="provider-verification">
            <small>{provider.verifiedAt ? "Last verified " + provider.verifiedAt : "This key has not been tested yet."}</small>
            <button type="button" disabled={!storageReady || Boolean(pending)}
              onClick={(event) => submit(event, "test")}>
              {pending === "test" ? "Testing…" : "Test connection"}
            </button>
          </div>
        )}
        <form method="post" action="/providers/credentials" onSubmit={(event) => submit(event, "save")}>
          {provider.requiresAccountId && (
            <label>
              Cloudflare account ID
              <input name="accountId" defaultValue={provider.accountId ?? ""}
                autoComplete="off" autoCapitalize="none" spellCheck={false}
                required pattern="[0-9a-fA-F]{32}" maxLength={32}
                disabled={!storageReady || Boolean(pending)} />
            </label>
          )}
          <label>
            {provider.configured ? "Replacement API key" : "API key"}
            <input name="key" type="password" placeholder="Paste API key"
              autoComplete="new-password" autoCapitalize="none" spellCheck={false} required maxLength={4096}
              disabled={!storageReady || Boolean(pending)} />
          </label>
          <button className="primary" type="submit" disabled={!storageReady || Boolean(pending)}>
            {pending === "save" ? "Checking…" : "Verify and save"}
          </button>
        </form>
        {notice && <p className="credential-notice" role={notice.ok ? "status" : "alert"}>{notice.message}</p>}
      </div>
    </details>
  );
}

export default function CredentialSetup({ providers, storageReady }) {
  return (
    <section className="panel provider-credentials" id="provider-credentials" aria-labelledby="providers-credentials-title">
      <div className="providers-section-heading">
        <span className="provider-symbol"><KeyRound size={18} aria-hidden="true" /></span>
        <div>
          <h2 id="providers-credentials-title">Provider connections</h2>
          <p>Connect, test, or replace provider API keys.</p>
        </div>
      </div>
      {!storageReady && <p role="alert">Set PROVIDER_CREDENTIALS_KEY on the console server to enable credential storage.</p>}
      <div className="provider-connections">
        {providers.map((provider) =>
          <CredentialForm key={provider.id} provider={provider} storageReady={storageReady} />)}
      </div>
    </section>
  );
}
