import { Fragment } from "react";

// Minimal, XSS-safe markdown: fenced code, inline code, bold. Everything is rendered as React text nodes.
function inline(text, keyPrefix) {
  const parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  return parts.map((p, i) => {
    if (p.startsWith("`") && p.endsWith("`") && p.length > 2) return <code key={`${keyPrefix}${i}`}>{p.slice(1, -1)}</code>;
    if (p.startsWith("**") && p.endsWith("**") && p.length > 4) return <strong key={`${keyPrefix}${i}`}>{p.slice(2, -2)}</strong>;
    return <Fragment key={`${keyPrefix}${i}`}>{p}</Fragment>;
  });
}

function Rich({ text }) {
  const segments = text.split(/```(\w*)\n?([\s\S]*?)(?:```|$)/g);
  const out = [];
  for (let i = 0; i < segments.length; i += 3) {
    if (segments[i]) out.push(<p key={`t${i}`} className="text">{inline(segments[i], `i${i}`)}</p>);
    if (i + 2 < segments.length) {
      out.push(
        <pre key={`c${i}`}>
          {segments[i + 1] && <span className="lang">{segments[i + 1]}</span>}
          <code>{segments[i + 2]}</code>
        </pre>
      );
    }
  }
  return <>{out}</>;
}

export default function Message({ message }) {
  const { role, content, intent, confidence, entities = [], streaming } = message;
  return (
    <div className={`msg ${role}`}>
      <div className="avatar" aria-hidden="true">{role === "user" ? "🧑" : "🤖"}</div>
      <div className="bubble">
        {role === "assistant" ? <Rich text={content || ""} /> : <p className="text">{content}</p>}
        {streaming && !content && <span className="typing"><i /><i /><i /></span>}
        {role === "user" && intent && (
          <div className="nlu">
            <span className="chip intent" title={`confidence ${confidence}`}>intent: {intent}</span>
            {entities.map((e, i) => (
              <span key={i} className={`chip ent ${e.type}`} title={e.type}>{e.text} · {e.type.toLowerCase()}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
