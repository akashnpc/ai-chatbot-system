import { lazy, memo, Suspense, useRef, useState } from "react";
import { CheckIcon, CopyIcon, RetryIcon, SparkIcon } from "./Icons.jsx";
import { copyText } from "../lib/clipboard.js";

// Markdown + syntax highlighting is the heaviest part of the bundle: load it after the login screen.
const loadMarkdown = () => import("./Markdown.jsx");
const Markdown = lazy(loadMarkdown);
/** Start fetching the chunk early (Chat calls this on mount) so replies never flash unrendered text. */
export const preloadMarkdown = () => {
  loadMarkdown().catch(() => {});
};

function TypingIndicator({ thinking }) {
  return (
    <span className="typing" role="status" aria-label={thinking ? "Assistant is reasoning" : "Assistant is thinking"}>
      <i /><i /><i />
      {thinking && <em className="thinking-label">Thinking…</em>}
    </span>
  );
}

function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  async function copy() {
    if (await copyText(text)) {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1800);
    }
  }
  return (
    <button type="button" className="icon-btn" onClick={copy} aria-label={copied ? "Copied" : "Copy reply"} title="Copy">
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}

const place = (s) => (s.page ? (s.pageEnd && s.pageEnd !== s.page ? `pp. ${s.page}-${s.pageEnd}` : `p. ${s.page}`) : "");

/** Where the answer came from: one chip per retrieved excerpt; click a chip to read the passage. */
function Sources({ sources }) {
  const [open, setOpen] = useState(null);
  if (!sources?.length) return null;
  const shown = sources.find((s) => s.n === open);
  return (
    <div className="sources" aria-label="Sources">
      <span className="sources-label">Sources</span>
      {sources.map((s) => (
        <button
          key={s.n}
          type="button"
          className="source-chip"
          aria-expanded={open === s.n}
          onClick={() => setOpen(open === s.n ? null : s.n)}
          title={s.section || s.name}
        >
          <b>{s.n}</b>
          <span>{[s.name, place(s)].filter(Boolean).join(" · ")}</span>
        </button>
      ))}
      {shown && (
        <p className="source-detail" role="note">
          <strong>{[shown.name, place(shown), shown.section].filter(Boolean).join(" · ")}</strong>
          {shown.snippet}…
        </p>
      )}
    </div>
  );
}

function NluChips({ intent, confidence, entities }) {
  if (!intent) return null;
  return (
    <div className="nlu" aria-label="Detected intent and entities">
      <span className="chip intent" title={`confidence ${confidence}`}>{intent.replace(/_/g, " ")}</span>
      {entities?.map((e, i) => (
        <span key={`${e.start}-${i}`} className="chip" title={e.type}>
          {e.text} <small>{e.type.toLowerCase()}</small>
        </span>
      ))}
    </div>
  );
}

function Message({ message, onRetry }) {
  const { role, content, streaming, interrupted, failed } = message;

  if (role === "user") {
    return (
      <article className="row user" aria-label="You said">
        <div className="user-col">
          <div className="bubble">{content}</div>
          <NluChips intent={message.intent} confidence={message.confidence} entities={message.entities} />
        </div>
      </article>
    );
  }

  const waiting = streaming && !content;
  return (
    <article className={`row assistant${streaming ? " streaming" : ""}`} aria-label="Assistant replied" aria-busy={streaming || undefined}>
      <div className="avatar" aria-hidden="true"><SparkIcon width={16} height={16} /></div>
      <div className="content">
        {waiting ? (
          <TypingIndicator thinking={message.thinking} />
        ) : (
          <Suspense fallback={<div className="md-skeleton" aria-hidden="true" />}>
            <Markdown sources={message.sources}>{content}</Markdown>
          </Suspense>
        )}
        {interrupted && !streaming && !failed && (
          <p className="note">
            Generation stopped.{" "}
            {onRetry && (
              <button type="button" className="link" onClick={onRetry}><RetryIcon width={14} height={14} /> Regenerate</button>
            )}
          </p>
        )}
        {failed && !streaming && (
          <p className="note error-note">
            {failed}{" "}
            {onRetry && (
              <button type="button" className="link" onClick={onRetry}><RetryIcon width={14} height={14} /> Retry</button>
            )}
          </p>
        )}
        {!streaming && <Sources sources={message.sources} />}
        {!streaming && content && (
          <div className="actions">
            <CopyButton text={content} />
          </div>
        )}
      </div>
    </article>
  );
}

export default memo(Message);
