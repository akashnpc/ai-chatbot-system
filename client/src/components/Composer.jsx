import { useEffect, useRef } from "react";
import { SendIcon, StopIcon } from "./Icons.jsx";

const MAX_CHARS = 4000;

/** Auto-growing message box. Enter sends, Shift+Enter inserts a newline; becomes a Stop button while generating. */
export default function Composer({ value, onChange, onSend, onStop, generating, disabled, children }) {
  const ref = useRef(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value]);

  function onKeyDown(e) {
    if (e.key === "Escape" && generating) {
      onStop();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!generating) onSend();
    }
  }

  const canSend = value.trim().length > 0 && !disabled;
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        if (!generating && canSend) onSend();
      }}
    >
      {children}
      <div className="composer-box">
        <textarea
          ref={ref}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Message the assistant…"
          rows={1}
          maxLength={MAX_CHARS}
          aria-label="Message"
          autoComplete="off"
          enterKeyHint="send"
        />
        {generating ? (
          <button type="button" className="send stop" onClick={onStop} aria-label="Stop generating" title="Stop generating">
            <StopIcon />
          </button>
        ) : (
          <button type="submit" className="send" disabled={!canSend} aria-label="Send message" title="Send">
            <SendIcon />
          </button>
        )}
      </div>
      <p className="hint">{generating ? "Esc to stop" : "Enter to send · Shift+Enter for a new line"}{value.length > MAX_CHARS * 0.8 ? ` · ${value.length}/${MAX_CHARS}` : ""}</p>
    </form>
  );
}
