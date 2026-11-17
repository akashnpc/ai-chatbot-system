import { useCallback, useEffect, useRef, useState } from "react";
import { api, streamMessage } from "../api.js";
import useAutoScroll from "../hooks/useAutoScroll.js";
import Sidebar from "./Sidebar.jsx";
import Message, { preloadMarkdown } from "./Message.jsx";
import Composer from "./Composer.jsx";
import DocumentsPanel from "./DocumentsPanel.jsx";
import { ArrowDownIcon, MenuIcon } from "./Icons.jsx";

const SUGGESTIONS = [
  "Explain how JWT authentication works, with a short code example",
  "Compare REST and GraphQL in a table",
  "Write a Python function to reverse a linked list",
  "My name is Akash and I live in Noida. What can you do?",
];

// Idempotency key for one chat turn: re-sending the same key after a network drop can never create a duplicate.
const newClientId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

export default function Chat({ user, onLogout, health, theme, onToggleTheme }) {
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [documents, setDocuments] = useState([]);
  const [docLimits, setDocLimits] = useState(null);
  // Remembered per browser so the document mode you chose survives reloads.
  const [useDocs, setUseDocsState] = useState(() => {
    try {
      return localStorage.getItem("useDocs") !== "false";
    } catch {
      return true;
    }
  });
  const setUseDocs = (next) =>
    setUseDocsState((cur) => {
      const value = typeof next === "function" ? next(cur) : next;
      try {
        localStorage.setItem("useDocs", String(value));
      } catch {
        /* ignore */
      }
      return value;
    });
  const abortRef = useRef(null);
  const scroll = useAutoScroll(messages);

  const refreshList = useCallback(async () => {
    const r = await api.listConversations();
    setConversations(r.conversations);
    return r.conversations;
  }, []);

  const refreshDocs = useCallback(async () => {
    const r = await api.listDocuments();
    setDocuments(r.documents);
    setDocLimits(r.limits);
  }, []);

  const openConversation = useCallback(
    async (id) => {
      abortRef.current?.abort(); // leaving mid-reply = Stop (the server keeps what was generated)
      setGenerating(false);
      setError("");
      setActiveId(id);
      setSidebarOpen(false);
      try {
        const r = await api.getConversation(id);
        const msgs = r.conversation.messages;
        const tail = msgs[msgs.length - 1];
        // A question that never got a reply (server restarted, connection lost): offer Retry instead of a dead end.
        setMessages(
          tail?.role === "user" && tail.clientId
            ? [...msgs, { id: `a-missing-${tail.id}`, role: "assistant", content: "", failed: "No reply was received for this message." }]
            : msgs
        );
        scroll.pin();
      } catch (e) {
        setError(e.message);
      }
    },
    [scroll.pin]
  );

  useEffect(() => {
    preloadMarkdown();
    refreshDocs().catch(() => {});
    refreshList()
      .then((list) => list[0] && openConversation(list[0].id))
      .catch((e) => (e.status === 401 ? onLogout() : setError(e.message)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function newChat() {
    abortRef.current?.abort();
    setGenerating(false);
    setError("");
    setSidebarOpen(false);
    try {
      const r = await api.createConversation();
      setActiveId(r.conversation.id);
      setMessages([]);
      await refreshList();
    } catch (e) {
      setError(e.message);
    }
  }

  async function removeConversation(id) {
    if (!window.confirm("Delete this conversation?")) return;
    try {
      await api.deleteConversation(id);
      const list = await refreshList();
      if (id === activeId) {
        if (list[0]) openConversation(list[0].id);
        else {
          setActiveId(null);
          setMessages([]);
        }
      }
    } catch (e) {
      setError(e.message);
    }
  }

  async function renameConversation(id, title) {
    try {
      await api.renameConversation(id, title);
      await refreshList();
    } catch (e) {
      setError(e.message);
    }
  }

  /**
   * Streams one reply into the assistant message `botKey`. Handles every way a turn can end:
   * done · server error · user pressed Stop · connection dropped · request refused.
   */
  const run = useCallback(
    async ({ convId, content, clientId, userKey, botKey }) => {
      setError("");
      setGenerating(true);
      scroll.pin();
      const patch = (key, fn) => setMessages((m) => m.map((x) => (x.id === key ? fn(x) : x)));

      // Tokens are buffered and applied once per animation frame: smooth output and far fewer markdown re-parses.
      // requestAnimationFrame is paused in background tabs, so a short timer is the fallback: whichever fires first.
      let pending = "";
      let frame = 0;
      let timer = 0;
      const flush = () => {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        frame = timer = 0;
        if (!pending) return;
        const chunk = pending;
        pending = "";
        patch(botKey, (x) => ({ ...x, content: x.content + chunk, thinking: false }));
      };

      const ac = new AbortController();
      abortRef.current = ac;
      let outcome = "interrupted";
      let failure = null;
      try {
        outcome = await streamMessage(
          convId,
          content,
          {
            onMeta: (meta) => patch(userKey, (x) => ({ ...x, intent: meta.intent, confidence: meta.confidence, entities: meta.entities })),
            onSources: (sources) => patch(botKey, (x) => ({ ...x, sources })),
            onThinking: () => patch(botKey, (x) => (x.content ? x : { ...x, thinking: true })),
            onToken: (delta) => {
              pending += delta;
              if (!frame) {
                frame = requestAnimationFrame(flush);
                timer = setTimeout(flush, 80);
              }
            },
            onError: (message, info) => {
              failure = { message, partial: info?.partial };
            },
          },
          ac.signal,
          { useDocuments: useDocs, clientId }
        );
      } catch (err) {
        // Refused before streaming started (busy, unauthorised, invalid): nothing was saved, so undo the optimistic UI.
        if (err.status === 401) onLogout();
        setMessages((m) => m.filter((x) => x.id !== userKey && x.id !== botKey));
        setInput((cur) => cur || content);
        setError(err.message);
        setGenerating(false);
        return;
      } finally {
        flush();
      }

      patch(botKey, (x) => {
        const base = { ...x, streaming: false, thinking: false };
        const has = Boolean(x.content);
        if (outcome === "done") return base;
        if (outcome === "aborted") return has ? { ...base, interrupted: true } : { ...base, failed: "Stopped before any text was generated." };
        if (outcome === "error") return { ...base, interrupted: has, failed: failure?.message || "Something went wrong." };
        return { ...base, interrupted: has, failed: "The connection was lost before the reply finished." };
      });
      setGenerating(false);
      refreshList().catch(() => {});
    },
    [useDocs, scroll.pin, onLogout, refreshList]
  );

  async function send(text = input) {
    const content = text.trim();
    if (!content || generating) return;
    setError("");
    let id = activeId;
    try {
      if (!id) {
        const r = await api.createConversation();
        id = r.conversation.id;
        setActiveId(id);
      }
    } catch (err) {
      setError(err.message);
      return;
    }
    setInput("");
    const clientId = newClientId();
    const userKey = `u-${clientId}`;
    const botKey = `a-${clientId}`;
    setMessages((m) => [
      ...m,
      { id: userKey, role: "user", content, clientId, entities: [] },
      { id: botKey, role: "assistant", content: "", streaming: true },
    ]);
    run({ convId: id, content, clientId, userKey, botKey });
  }

  /** Re-send the turn that produced the last (failed / stopped / cut-off) reply. Same clientId, so no duplicate user message. */
  function retryLast() {
    if (generating || !activeId) return;
    const botIdx = messages.length - 1;
    const bot = messages[botIdx];
    const user = messages[botIdx - 1];
    if (bot?.role !== "assistant" || user?.role !== "user" || !user.clientId) return;
    setMessages((m) => m.map((x) => (x.id === bot.id ? { id: x.id, role: "assistant", content: "", streaming: true } : x)));
    run({ convId: activeId, content: user.content, clientId: user.clientId, userKey: user.id, botKey: bot.id });
  }

  const stop = () => abortRef.current?.abort();

  const last = messages[messages.length - 1];
  const canRetry = !generating && last?.role === "assistant" && (last.failed || last.interrupted) && messages[messages.length - 2]?.clientId;

  return (
    <div className="app">
      <Sidebar
        open={sidebarOpen}
        user={user}
        conversations={conversations}
        activeId={activeId}
        onNew={newChat}
        onOpen={openConversation}
        onDelete={removeConversation}
        onRename={renameConversation}
        onLogout={onLogout}
        onClose={() => setSidebarOpen(false)}
        theme={theme}
        onToggleTheme={onToggleTheme}
      >
        <DocumentsPanel documents={documents} limits={docLimits} onChange={refreshDocs} onError={setError} />
      </Sidebar>

      <main className="chat" id="main">
        <header className="chat-header">
          <button className="icon-btn menu-btn" onClick={() => setSidebarOpen(true)} aria-label="Open conversations"><MenuIcon /></button>
          <h1>AI Chatbot</h1>
          {health && !health.llmConfigured && <span className="badge warn" title="No GROQ_API_KEY on the server">demo mode</span>}
          {health?.llmConfigured && <span className="badge">{health.model}</span>}
        </header>

        <div className="scroller" ref={scroll.ref} onScroll={scroll.onScroll} role="log" aria-label="Conversation" aria-live="off">
          <div className="thread">
            {messages.length === 0 ? (
              <section className="empty">
                <h2>How can I help, {user.name.split(" ")[0]}?</h2>
                <p>I remember this conversation, and I show the intent and entities I detect in your messages.</p>
                <div className="suggestions">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} onClick={() => send(s)}>{s}</button>
                  ))}
                </div>
              </section>
            ) : (
              messages.map((m, i) => <Message key={m.id} message={m} onRetry={i === messages.length - 1 && canRetry ? retryLast : undefined} />)
            )}
          </div>
        </div>
        <p className="sr-only" role="status" aria-live="polite">{generating ? "Assistant is responding" : ""}</p>

        {scroll.showJump && (
          <button className="jump" onClick={scroll.jump} aria-label="Scroll to latest message"><ArrowDownIcon /></button>
        )}

        {error && (
          <div className="banner error" role="alert">
            <span>{error}</span>
            <button className="link" onClick={() => setError("")} aria-label="Dismiss error">Dismiss</button>
          </div>
        )}

        <Composer value={input} onChange={setInput} onSend={() => send()} onStop={stop} generating={generating}>
          {documents.length > 0 && (
            <button type="button" className="docs-toggle" aria-pressed={useDocs} onClick={() => setUseDocs((v) => !v)} title="When on, answers are grounded in your uploaded documents">
              <span className="dot" aria-hidden="true" /> Use my documents ({documents.length})
            </button>
          )}
        </Composer>
      </main>
    </div>
  );
}
