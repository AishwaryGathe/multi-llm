"use client";
import Select from "./select";
import { useRef, useState, useTransition } from "react";
import { Plus, X, Copy as ClipboardCopy, Check, KeyRound } from "lucide-react";
import { createProject, issueKey, revokeKey, rotateKey } from "./actions";

export function Copy({ text }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="icon copy-button"
      type="button"
      aria-label={copied ? "Copied" : "Copy to clipboard"}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        } catch {
          window.prompt("Copy this value", text);
        }
      }}
    >
      {copied ? <Check size={15} aria-hidden="true" /> : <ClipboardCopy size={15} aria-hidden="true" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function CreateProject() {
  const ref = useRef(null);
  return (
    <>
      <button className="primary" onClick={() => ref.current.showModal()}>
        <Plus size={16} /> New project
      </button>
      <dialog ref={ref}>
        <div className="dialoghead">
          <h2>Create project</h2>
          <button
            className="icon"
            type="button"
            onClick={() => ref.current.close()}
          >
            <X size={16} aria-hidden="true" /> Close
          </button>
        </div>
        <form action={createProject}>
          <label>
            Project name
            <input
              name="name"
              autoFocus
              required
              maxLength={80}
              pattern=".*\S.*"
              placeholder="e.g. Customer support"
            />
          </label>
          <button className="primary">Create project</button>
        </form>
      </dialog>
    </>
  );
}
function KeyRow({ entry, pending, onRotate }) {
  const [overlap, setOverlap] = useState(24);
  const format = (date) => date ? date.slice(0, 16).replace("T", " ") + " UTC" : "—";
  return (
    <div className="key-entry">
      <div className="key-summary">
        <KeyRound size={18} />
        <code>{entry.prefix}…</code>
        <small className="key-status" data-active={!entry.revoked && !entry.expired}>
          {entry.revoked ? "Revoked" : entry.expired ? "Expired" : entry.rotated ? "Rotating" : "Active"}
        </small>
      </div>
      <dl className="key-dates">
        <div><dt>Created</dt><dd>{format(entry.createdAt)}</dd></div>
        <div><dt>Last used</dt><dd>{format(entry.lastUsedAt)}</dd></div>
        <div><dt>Expires</dt><dd>{entry.expiresAt ? format(entry.expiresAt) : "Never"}</dd></div>
      </dl>
      {!entry.revoked && !entry.expired && (
        <div className="key-actions">
          {!entry.rotated && (
            <form className="key-rotate" onSubmit={(event) => {
              event.preventDefault();
              onRotate(entry.id, overlap);
            }}>
              <Select label="Rotation overlap" value={overlap} onChange={setOverlap}
                disabled={pending} options={[
                  { value: 1, label: "1 hour" },
                  { value: 24, label: "24 hours" },
                  { value: 168, label: "7 days" },
                ]} />
              <button disabled={pending}>Rotate key</button>
            </form>
          )}
          <form action={revokeKey}>
            <input type="hidden" name="id" value={entry.id} />
            <button disabled={pending}>Revoke key</button>
          </form>
        </div>
      )}
    </div>
  );
}

export function ProjectKeys({ id, keys }) {
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  function reveal(operation, errorMessage) {
    start(async () => {
      setError("");
      try {
        setSecret(await operation());
      } catch {
        setError(errorMessage);
      }
    });
  }

  return (
    <>
      <form className="key-create" onSubmit={(event) => {
        event.preventDefault();
        const expiry = new FormData(event.currentTarget).get("expiry");
        reveal(() => issueKey(id, expiry), "Key creation failed. Please try again.");
      }}>
        <label>
          Expiry in days (optional)
          <input type="number" name="expiry" min="1" max="3650" placeholder="Never" />
        </label>
        <button className="secondary" disabled={pending || Boolean(secret)}>
          <KeyRound size={15} aria-hidden="true" /> {pending ? "Working…" : "Create API key"}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {secret && (
        <div className="secret" role="status">
          <strong>Save your new key now</strong>
          <p>This secret is shown once.</p>
          <code>{secret}</code>
          <Copy text={secret} />
          <button onClick={() => setSecret("")}>Done</button>
        </div>
      )}
      {!keys.length && <p className="product-help">No API keys yet. Create one to connect your first client.</p>}
      {keys.map((entry) => (
        <KeyRow key={entry.id} entry={entry} pending={pending || Boolean(secret)}
          onRotate={(keyId, overlap) => reveal(
            () => rotateKey(id, keyId, overlap),
            "Rotation failed. Refresh the page and check the key status.",
          )}
        />
      ))}
    </>
  );
}
