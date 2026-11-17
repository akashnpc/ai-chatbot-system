import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  const [useDocs, setUseDocs] = useState(true);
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

  const openConversation = useCallback(async (id) => {
    abortRef.current?.abort();
    setGenerating(false);
    setError("");
    setActiveId(id);
    setSidebarOpen(false);
    try {
      const r = await api.getConversation(id);
      setMessages(r.conversation.messages);
      scroll.pin();
    } catch (e) {
      setError(e.message);
    }
  }, [scroll.pin]);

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
    setGenerating(true);
    scroll.pin();
    const stamp = Date.now();
    const userMsg = { id: `u-${stamp}`, role: "user", content, entities: [] };
    const botMsg = { id: `a-${stamp}`, role: "assistant", content: "", streaming: true };
    setMessages((m) => [...m, userMsg, botMsg]);

    // Batch streamed tokens into one state update per animation frame (smooth, and far fewer markdown re-parses).
    let pending = "";
    let frame = 0;
    const flush = () => {
      frame = 0;
      if (!pending) return;
      const chunk = pending;
      pending = "";
      setMessages((m) => m.map((x) => (x.id === botMsg.id ? { ...x, content: x.content + chunk } : x)));
    };

    const ac = new AbortController();
    abortRef.current = ac;
    try {
      await streamMessage(
        id,
        content,
        {
          onMeta: (meta) =>
            setMessages((m) => m.map((x) => (x.id === userMsg.id ? { ...x, intent: meta.intent, confidence: meta.confidence, entities: meta.entities } : x))),
          onSources: (sources) => setMessages((m) => m.map((x) => (x.id === botMsg.id ? { ...x, sources } : x))),
          onToken: (delta) => {
            pending += delta;
            if (!frame) frame = requestAnimationFrame(flush);
          },
          onError: (msg) => setError(msg),
        },
        ac.signal,
        { useDocuments: useDocs }
      );
    } catch (err) {
      setError(err.message);
      if (err.status === 401) onLogout();
    } finally {
      cancelAnimationFrame(frame);
      flush();
      setMessages((m) => m.filter((x) => !(x.id === botMsg.id && !x.content)).map((x) => (x.id === botMsg.id ? { ...x, streaming: false } : x)));
      setGenerating(false);
      refreshList().catch(() => {});
    }
  }

  const stop = () => abortRef.current?.abort();
  const status = useMemo(() => (generating ? "Assistant is responding" : ""), [generating]);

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
              messages.map((m) => <Message key={m.id} message={m} />)
            )}
          </div>
        </div>
        <p className="sr-only" role="status" aria-live="polite">{status}</p>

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
