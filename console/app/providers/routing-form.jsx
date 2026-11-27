"use client";

import { useActionState, useState } from "react";
import { ArrowRight, Check, Route } from "lucide-react";
import { providerOrder } from "../../lib/provider-order";
import Select from "../select";
import ModelPicker from "./model-picker";

const ready = (provider) => provider.configured && !provider.disabled;

export default function RoutingForm({ action, providers, settings }) {
  const [notice, submit, pending] = useActionState(action, null);
  const [preferred, setPreferred] = useState(settings.preferred);
  const [fallback, setFallback] = useState(settings.fallback);
  const [prioritizeFast, setPrioritizeFast] = useState(settings.prioritize_fast_chat);
  const [edited, setEdited] = useState(false);
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  const order = providerOrder(preferred, fallback)
    .map((id) => byId.get(id))
    .filter((provider) => provider.id === preferred || ready(provider));
  const options = providers
    .filter((provider) => ready(provider) || provider.id === settings.preferred)
    .map((provider) => ({
      value: provider.id,
      label: provider.name + (ready(provider) ? "" : " · Unavailable"),
    }));

  return (
    <form action={submit} className="provider-form" onSubmit={() => setEdited(false)}>
      <section className="panel routing-settings" aria-labelledby="routing-settings-title">
        <div className="providers-section-heading">
          <span className="provider-symbol"><Route size={18} aria-hidden="true" /></span>
          <div>
            <h2 id="routing-settings-title">Workspace routing</h2>
            <p>Defaults for chat and products that inherit workspace routing.</p>
          </div>
        </div>
        <div className="routing-settings-body">
          <Select name="preferred" label="Primary provider" value={preferred} options={options}
            onChange={(value) => {
              setPreferred(value);
              setEdited(true);
            }} />
          <div className="routing-options">
            <label className="provider-fallback">
              <input type="checkbox" name="fallback" checked={fallback}
                onChange={(event) => {
                  setFallback(event.target.checked);
                  setEdited(true);
                }} />
              <span>
                <strong>Automatic fallback</strong>
                <small>Try another provider on quota limits or availability errors.</small>
              </span>
            </label>
            <label className="provider-fallback">
              <input type="checkbox" name="prioritize_fast_chat" checked={prioritizeFast}
                onChange={(event) => {
                  setPrioritizeFast(event.target.checked);
                  setEdited(true);
                }} />
              <span>
                <strong>Prioritize fast models</strong>
                <small>Use measured response times for workspace chat.</small>
              </span>
            </label>
          </div>
          <div className="provider-route-preview">
            <span className="provider-route-label">{prioritizeFast ? "Default provider order" : "Routing order"}</span>
            <ol aria-live="polite">
              {order.map((provider, index) => (
                <li key={provider.id}>
                  {index > 0 && <ArrowRight size={14} aria-hidden="true" />}
                  <span className={ready(provider) ? undefined : "route-unavailable"}>
                    {provider.name}{!ready(provider) && " (unavailable)"}
                  </span>
                </li>
              ))}
            </ol>
            {fallback && order.length === 1 && <small>Connect another provider to use fallback.</small>}
          </div>
        </div>
      </section>

      <ModelPicker settings={settings} onEdit={() => setEdited(true)} />
      <div className="provider-save">
        <button type="submit" className="primary" disabled={pending}>
          {pending ? "Saving…" : "Save routing"}
        </button>
        {edited && <small>Unsaved changes</small>}
        {!edited && notice && (
          <span role={notice.ok ? "status" : "alert"}>
            {notice.ok && <Check size={16} aria-hidden="true" />} {notice.message}
          </span>
        )}
      </div>
    </form>
  );
}
