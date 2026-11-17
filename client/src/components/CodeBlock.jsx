import { useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "./Icons.jsx";
import { copyText } from "../lib/clipboard.js";

// Plain text of a hast node (the highlighted <code> is full of <span>s, but we copy the raw source).
function hastText(node) {
  if (!node) return "";
  if (node.type === "text") return node.value;
  return (node.children || []).map(hastText).join("");
}

function languageOf(node) {
  const code = node?.children?.find((c) => c.tagName === "code");
  const cls = code?.properties?.className || [];
  const lang = cls.find((c) => typeof c === "string" && c.startsWith("language-"));
  return lang ? lang.slice(9) : "";
}

/** Replaces <pre>: header with language label + copy button, then the highlighted code. */
export default function CodeBlock({ node, children }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  const lang = languageOf(node);

  async function copy() {
    if (await copyText(hastText(node).replace(/\n$/, ""))) {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1800);
    }
  }

  return (
    <div className="code-block">
      <div className="code-head">
        <span className="code-lang">{lang || "text"}</span>
        <button type="button" className="code-copy" onClick={copy} aria-label={copied ? "Copied" : "Copy code"}>
          {copied ? <CheckIcon width={14} height={14} /> : <CopyIcon width={14} height={14} />}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre tabIndex={0}>{children}</pre>
    </div>
  );
}
