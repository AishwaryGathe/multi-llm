"use client";

import Select from "../../select";
import Link from "next/link";
import { useState } from "react";

export default function RoutingPicker({ options, initialModels, initialPriority, initialQualityRun, initialQualityClass }) {
  const [mode, setMode] = useState(initialModels ? "custom" : "workspace");
  const [models, setModels] = useState(initialModels ?? []);
  const [prioritizeFast, setPrioritizeFast] = useState(initialPriority);
  const [qualityClass, setQualityClass] = useState(initialQualityClass ?? "instruction_following");
  const [candidate, setCandidate] = useState("");
  const available = options.filter(({ id }) => !models.includes(id));
  const labels = new Map(options.map(({ id, label }) => [id, label]));

  function move(index, direction) {
    const reordered = [...models];
    const target = index + direction;
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    setModels(reordered);
  }

  return (
    <>
      <Select label="Routing mode" name="routing_mode" value={mode} onChange={setMode} options={[
        { value: "workspace", label: "Inherit workspace routing" },
        { value: "custom", label: "Use a project model policy" },
      ]} />
      <div>
        <label className="provider-fallback">
          <input type="checkbox" name="prioritize_fast_models" checked={prioritizeFast}
            onChange={(event) => setPrioritizeFast(event.target.checked)} />
          <span>
            <strong>Prioritize fast models</strong>
            <small>Use measured response times to choose among the models available to this product.</small>
          </span>
        </label>
        <Link className="doclink" href="/providers/health/models?traffic=product_completion">
          View product model rankings
        </Link>
      </div>
      {mode === "custom" && (
        <>
          {!prioritizeFast && (
            <div className="product-limit-fields">
              <label>
                Quality evaluation run ID
                <input name="quality_eval_run_id" defaultValue={initialQualityRun ?? ""} maxLength={64} />
                <small>Leave empty to use the saved model order.</small>
              </label>
              <Select label="Quality task" name="quality_task_class" value={qualityClass} onChange={setQualityClass}
                options={[
                  { value: "instruction_following", label: "Instruction following" },
                  { value: "tool_selection", label: "Tool selection" },
                ]} />
            </div>
          )}
          <p>{prioritizeFast
            ? "The ranking can move faster models ahead of this saved order."
            : "The first model is preferred. Fallback follows the order below."}</p>
          {models.map((id, index) => (
            <div className="routing-model" key={id}>
              <input type="hidden" name="routing_model" value={id} />
              <div>
                <strong>{labels.get(id) ?? id}</strong>
                <small>{index === 0 ? "Preferred by default" : "Fallback " + index}</small>
              </div>
              <div className="routing-controls">
                <button type="button" disabled={index === 0}
                  aria-label={"Move " + (labels.get(id) ?? id) + " up"}
                  onClick={() => move(index, -1)}>Move up</button>
                <button type="button" disabled={index === models.length - 1}
                  aria-label={"Move " + (labels.get(id) ?? id) + " down"}
                  onClick={() => move(index, 1)}>Move down</button>
                <button type="button" aria-label={"Remove " + (labels.get(id) ?? id)}
                  onClick={() => setModels(models.filter((model) => model !== id))}>
                  Remove
                </button>
              </div>
            </div>
          ))}
          {available.length > 0 && (
            <div className="product-model-add">
              <Select label="Model to add" value={candidate} onChange={setCandidate}
                placeholder="Choose a model"
                options={available.map(({ id, label }) => ({ value: id, label }))} />
              <button type="button" disabled={!candidate} onClick={() => {
                setModels([...models, candidate]);
                setCandidate("");
              }}>Add model</button>
            </div>
          )}
        </>
      )}
    </>
  );
}
