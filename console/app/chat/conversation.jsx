"use client";
import { providers } from "../../lib/provider-config";
import { routingModels } from "../../lib/routing-models";
import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import { ArrowUp, Plus, History, MessageSquare } from "lucide-react";
import { sseData } from "../../lib/sse";
import BrandMark from "../brand-mark";
import Select from "../select";
import { Copy } from "../controls";

const storage = "gemma-console.chats.v1";
const suggestions = ["Explain a concept", "Draft an email", "Review some code"];
const starters = [
  "Explain how ",
  "Help me draft an email about ",
  "Please review this code:\n",
];

export default function Conversation() {
  const [provider, setProvider] = useState("auto");
  const [model, setModel] = useState("");
  const [chats, setChats] = useState([]);
  const [id, setId] = useState(null);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [streamed, setStreamed] = useState(null);
  const [routingProgress, setRoutingProgress] = useState(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(true);
  const [ready, setReady] = useState(false);
  const history = useRef(null),
    composer = useRef(null),
    end = useRef(null),
    sending = useRef(false);
  const chat = chats.find((c) => c.id === id);
  const messages = chat?.messages || [];
  const providerModels = routingModels.filter((entry) => entry.provider === provider);
  useEffect(() => {
    try {
      const data = JSON.parse(localStorage.getItem(storage) || "{}");
      if (
        Array.isArray(data.chats) &&
        data.chats.every(
          (c) =>
            typeof c?.id === "string" &&
            Array.isArray(c.messages) &&
            c.messages.every((m) => typeof m?.content === "string"),
        )
      ) {
        setChats(data.chats);
        setId(data.id);
      }
    } catch {
      setSaved(false);
    }
    setReady(true);
  }, []);
  useEffect(() => {
    if (!ready || pending) return;
    try {
      localStorage.setItem(storage, JSON.stringify({ chats, id }));
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }, [chats, id, ready, pending]);
  useEffect(() => {
    if (messages.length) end.current?.scrollIntoView({ block: "nearest" });
  }, [id, messages.length, pending, streamed?.content]);
  function select(next) {
    setId(next);
    setDraft("");
    setError("");
    history.current?.close();
    composer.current?.focus();
  }
  async function send(continuation = false) {
    if (!ready || sending.current || (!continuation && !draft.trim())) return;
    sending.current = true;
    const content = draft.trim(),
      nextId = id || crypto.randomUUID();
    const turns = continuation
      ? messages
      : [...messages, { role: "user", content }];
    const prior = chats;
    setChats([
      { id: nextId, messages: turns },
      ...chats.filter((c) => c.id !== nextId),
    ]);
    setId(nextId);
    if (!continuation) setDraft("");
    setError("");
    setPending(true);
    let answer = { role: "assistant", content: "" };
    function saveAnswer() {
      const completed = continuation
        ? { ...answer, content: turns.at(-1).content + "\n" + answer.content }
        : answer;
      setChats((current) => current.map((entry) => entry.id === nextId ? {
        ...entry,
        messages: [...(continuation ? turns.slice(0, -1) : turns), completed],
      } : entry));
    }

    try {
      const response = await fetch("/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ turns, continuation, selection: { provider, model } }),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        throw new Error(failure?.error?.message ?? "Unable to send. Try again.");
      }
      let complete = false;
      for await (const event of sseData(response.body)) {
        if (event === "[DONE]") {
          complete = true;
          break;
        }
        const chunk = JSON.parse(event);
        if (chunk.error) throw new Error(chunk.error.message);
        if (chunk.progress) {
          setRoutingProgress(chunk.progress);
          continue;
        }
        const delta = chunk.choices?.[0]?.delta?.content;
        if (!delta) continue;
        answer = { ...answer, model: chunk.model, content: answer.content + delta };
        setStreamed(answer);
      }
      if (!complete) throw new Error("The response stream was interrupted.");
      saveAnswer();
    } catch (cause) {
      if (answer.content.trim()) {
        saveAnswer();
      } else {
        setChats(prior);
        setId(id);
        if (!continuation) setDraft(content);
      }
      setError(cause.message || "Unable to send. Try again.");
    } finally {
      setStreamed(null);
      setRoutingProgress(null);
      sending.current = false;
      setPending(false);
      composer.current?.focus();
    }
  }
  return (
    <div className="chat">
      <div className="chatbar">
        <strong>
          <BrandMark size={26} />
          Multi-LLM chat
        </strong>
        <div>
          <button
            disabled={pending}
            onClick={() => history.current.showModal()}
          >
            <History size={15} />
            History
          </button>
          <button disabled={pending} onClick={() => select(null)}>
            <Plus size={15} />
            New chat
          </button>
        </div>
      </div>
      <div className="chat-routing">
        <Select label="Provider" value={provider} disabled={pending}
          onChange={(next) => {
            setProvider(next);
            setModel("");
          }}
          options={[
            { value: "auto", label: "Workspace routing" },
            ...Object.entries(providers).map(([id, { name }]) => ({ value: id, label: name })),
          ]} />
        {providerModels.length === 1 && (
          <div className="chat-fixed-model">
            <span>Model</span><strong>{providers[provider].subtitle}</strong>
          </div>
        )}
        {providerModels.length > 1 && (
          <Select label="Model" value={model} disabled={pending} onChange={setModel}
            options={[
              { value: "", label: provider === "nvidia" ? "Workspace NVIDIA pool" : "Provider default" },
              ...providerModels.map(({ model }) => ({ value: model, label: model })),
            ]} />
        )}
      </div>
      <dialog ref={history}>
        <div className="dialoghead">
          <h2>Chat history</h2>
          <button onClick={() => history.current.close()}>Close</button>
        </div>
        <p>Saved in this browser.</p>
        {!chats.length && <p>No conversations yet.</p>}
        {chats.map((c) => (
          <button
            className="history-item"
            key={c.id}
            onClick={() => select(c.id)}
          >
            <MessageSquare size={15} />
            {c.messages[0]?.content.slice(0, 64)}
          </button>
        ))}
      </dialog>
      <div className="transcript" role="log" aria-label="Conversation">
        {messages.length === 0 ? (
          <div className="chat-welcome">
            <BrandMark size={58} />
            <h1>What can I help with?</h1>
            <div className="suggestions">
              {suggestions.map((label, i) => (
                <button
                  key={label}
                  onClick={() => {
                    setDraft(starters[i]);
                    composer.current.focus();
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m, i) => (
            <div className={"turn " + m.role} key={i}>
              <small>{m.role === "user" ? "You" : m.model || "Assistant"}</small>
              {m.role === "user" ? (
                <p>{m.content}</p>
              ) : (
                <>
                  <Markdown skipHtml disallowedElements={["img"]}>
                    {m.content}
                  </Markdown>
                  <Copy text={m.content} />
                  {i === messages.length - 1 && (
                    <button disabled={pending} onClick={() => send(true)}>
                      Continue response
                    </button>
                  )}
                </>
              )}
            </div>
          ))
        )}
        {streamed && (
          <div className="turn assistant">
            <small>{streamed.model}</small>
            <Markdown skipHtml disallowedElements={["img"]}>{streamed.content}</Markdown>
          </div>
        )}
        {pending && !streamed && (
          <p className="thinking" role="status">
            {routingProgress
              ? `${routingProgress.model} was slow to start. Trying ${routingProgress.nextModel}…`
              : "Generating a response…"}
          </p>
        )}
        <div ref={end} />
      </div>
      <div className="compose-area">
        {error && <p role="alert">{error}</p>}
        {!saved && (
          <p role="status">Chat history could not be saved in this browser.</p>
        )}
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <textarea
            ref={composer}
            rows={2}
            maxLength={64000}
            disabled={!ready || pending}
            aria-label="Message the model"
            placeholder="Message the model…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                e.currentTarget.form.requestSubmit();
              }
            }}
          />
          <button
            aria-label={pending ? "Sending message" : error && draft ? "Retry message" : "Send message"}
            className="primary"
            disabled={!ready || pending || !draft.trim()}
          >
            <ArrowUp size={16} aria-hidden="true" /> {pending ? "Sending…" : error && draft ? "Retry" : "Send"}
          </button>
        </form>
      </div>
    </div>
  );
}
