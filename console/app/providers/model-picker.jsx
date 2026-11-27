"use client";

import Select from "../select";
import { useState } from "react";
import { ChevronDown, Cpu } from "lucide-react";
import catalog from "../../lib/nvidia-catalog.json";

const chat = catalog.filter((model) => model.eligible);

export default function ModelPicker({ settings, onEdit }) {
  const [mode, setMode] = useState(settings.nvidia_mode);
  const [selected, setSelected] = useState(
    settings.nvidia_selection.filter((id) => chat.some((model) => model.id === id)),
  );
  const [model, setModel] = useState(settings.nvidia_model);
  const [search, setSearch] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const shown = chat.filter(({ id }) =>
    id.toLowerCase().includes(search.trim().toLowerCase()) &&
    (!selectedOnly || selected.includes(id)),
  );
  const summary = mode === "all" ? "Rotate across all " + chat.length + " chat models"
    : mode === "single" ? model
    : "Rotate across " + selected.length + " selected " + (selected.length === 1 ? "model" : "models");

  return (
    <details className="panel provider-nvidia">
      <summary>
        <span className="provider-symbol"><Cpu size={19} aria-hidden="true" /></span>
        <span><strong>NVIDIA model settings</strong><small>{summary}</small></span>
        <ChevronDown size={19} aria-hidden="true" />
      </summary>
      <div className="provider-model-picker">
        <p>These settings apply whenever workspace routing reaches NVIDIA.</p>
        <Select label="Model strategy" name="mode" value={mode} onChange={(value) => { setMode(value); onEdit(); }} options={[
          { value: "all", label: "Rotate across all models" },
          { value: "selected", label: "Rotate across selected models" },
          { value: "single", label: "Use a single model" },
        ]} />
        {mode === "single" && (
          <Select label="NVIDIA model" name="model" value={model} onChange={(value) => { setModel(value); onEdit(); }}
            options={[...new Set([...chat.map(({ id }) => id), settings.nvidia_model])]
              .map((id) => ({ value: id, label: id }))} />
        )}
        {mode === "selected" && (
          <>
            {selected.map((id) => <input key={id} type="hidden" name="selection" value={id} />)}
            <div className="provider-model-tools">
              <label>
                Find a model
                <input type="search" value={search} placeholder="Search by name or provider"
                  onChange={(event) => setSearch(event.target.value)} />
              </label>
              <label className="provider-selected-only">
                <input type="checkbox" checked={selectedOnly} onChange={(event) => setSelectedOnly(event.target.checked)} />
                Selected only
              </label>
            </div>
            <p aria-live="polite">{selected.length} selected</p>
            <div className="provider-model-list">
              {shown.map(({ id, name }) => (
                <label key={id}>
                  <input type="checkbox" checked={selected.includes(id)}
                    onChange={(event) => {
                      setSelected(event.target.checked
                        ? [...selected, id] : selected.filter((item) => item !== id));
                      onEdit();
                    }}
                  />
                  <span><strong>{name}</strong><small>{id}</small></span>
                </label>
              ))}
              {!shown.length && <p>No models match this view.</p>}
            </div>
          </>
        )}
      </div>
    </details>
  );
}
