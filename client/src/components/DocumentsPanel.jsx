import { useRef, useState } from "react";
import { api } from "../api.js";
import { CloseIcon, FileIcon, PlusIcon } from "./Icons.jsx";

const ACCEPT = ".pdf,.docx,.txt,.md,.markdown";
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Upload + list + delete documents used for retrieval-augmented answers. State lives in Chat so the composer can react to it. */
export default function DocumentsPanel({ documents, limits, onChange, onError }) {
  const [busy, setBusy] = useState([]); // names being processed
  const [drag, setDrag] = useState(false);
  const input = useRef(null);

  async function upload(files) {
    for (const file of files) {
      if (limits?.maxBytes && file.size > limits.maxBytes) {
        onError(`${file.name} is larger than ${kb(limits.maxBytes)}.`);
        continue;
      }
      setBusy((b) => [...b, file.name]);
      try {
        const res = await api.uploadDocument(file);
        if (res.warning) onError(res.warning);
        await onChange();
      } catch (e) {
        onError(`${file.name}: ${e.message}`);
      } finally {
        setBusy((b) => b.filter((n) => n !== file.name));
      }
    }
  }

  async function remove(doc) {
    if (!window.confirm(`Remove "${doc.name}" from your documents?`)) return;
    try {
      await api.deleteDocument(doc.id);
      await onChange();
    } catch (e) {
      onError(e.message);
    }
  }

  return (
    <section
      className={`docs${drag ? " drag" : ""}`}
      aria-label="Documents"
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        upload([...e.dataTransfer.files]);
      }}
    >
      <div className="docs-head">
        <h2>Documents</h2>
        <button className="icon-btn" onClick={() => input.current?.click()} aria-label="Upload documents" title="Upload PDF, DOCX, TXT or Markdown">
          <PlusIcon width={16} height={16} />
        </button>
        <input ref={input} type="file" accept={ACCEPT} multiple hidden onChange={(e) => { upload([...e.target.files]); e.target.value = ""; }} />
      </div>

      {documents.length === 0 && busy.length === 0 && (
        <p className="muted small">Upload PDF, DOCX, TXT or Markdown files (or drop them here) and ask questions about them.</p>
      )}

      <ul className="doc-list">
        {documents.map((d) => (
          <li key={d.id} className="doc">
            <FileIcon width={15} height={15} />
            <span className="doc-name" title={d.name}>{d.name}</span>
            <span className="muted small doc-meta">
              {d.pageCount ? `${d.pageCount}p · ` : ""}{d.chunkCount} chunks · {kb(d.size)}{!d.embedded ? " · keyword only" : ""}
            </span>
            <button className="icon-btn" onClick={() => remove(d)} aria-label={`Remove ${d.name}`}><CloseIcon width={14} height={14} /></button>
          </li>
        ))}
        {busy.map((name) => (
          <li key={`busy-${name}`} className="doc busy" aria-busy="true">
            <span className="spinner" aria-hidden="true" />
            <span className="doc-name" title={name}>{name}</span>
            <span className="muted small doc-meta" role="status">Indexing…</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
