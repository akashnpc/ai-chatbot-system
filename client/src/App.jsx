import { useCallback, useEffect, useRef, useState } from "react";
import { api, setToken, hasToken, streamMessage } from "./api.js";
import AuthForm from "./components/AuthForm.jsx";
import Sidebar from "./components/Sidebar.jsx";
import Message from "./components/Message.jsx";

export default function App() {
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(hasToken());
  const [health, setHealth] = useState(null);

  useEffect(() => {
    api.health().then(setHealth).catch(() => {});
    if (!hasToken()) return;
    api
      .me()
      .then((r) => setUser(r.user))
      .catch(() => setToken(null))
      .finally(() => setBooting(false));
  }, []);

  const onAuth = ({ token, user }) => {
    setToken(token);
    setUser(user);
  };
  const logout = () => {
    setToken(null);
    setUser(null);
  };

  if (booting) return <div className="center muted">Loading…</div>;
  if (!user) return <AuthForm onAuth={onAuth} health={health} />;
  return <Chat user={user} onLogout={logout} health={health} />;
}

function Chat({ user, onLogout, health }) {
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const abortRef = useRef(null);
  const endRef = useRef(null);

  const refreshList = useCallback(async () => {
    const r = await api.listConversations();
    setConversations(r.conversations);
    return r.conversations;
  }, []);

  useEffect(() => {
    refreshList()
      .then((list) => list[0] && openConversation(list[0].id))
      .catch((e) => (e.status === 401 ? onLogout() : setError(e.message)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  async function openConversation(id) {
    abortRef.current?.abort();
    setSending(false);
    setError("");
    setActiveId(id);
    setSidebarOpen(false);
    try {
      const r = await api.getConversation(id);
      setMessages(r.conversation.messages);
    } catch (e) {
      setError(e.message);
    }
  }

  async function newChat() {
    abortRef.current?.abort();
    setSending(false);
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

  async function send(e) {
    e?.preventDefault();
    const content = input.trim();
    if (!content || sending) return;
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
    setSending(true);
    const tempUser = { id: `u-${Date.now()}`, role: "user", content, entities: [] };
    const tempBot = { id: `a-${Date.now()}`, role: "assistant", content: "", streaming: true };
    setMessages((m) => [...m, tempUser, tempBot]);

    const ac = new AbortController();
    abortRef.current = ac;
    try {
      await streamMessage(
        id,
        content,
        {
          onMeta: (meta) =>
            setMessages((m) =>
              m.map((x) => (x.id === tempUser.id ? { ...x, intent: meta.intent, confidence: meta.confidence, entities: meta.entities } : x))
            ),
          onToken: (delta) => setMessages((m) => m.map((x) => (x.id === tempBot.id ? { ...x, content: x.content + delta } : x))),
          onError: (msg) => setError(msg),
        },
        ac.signal
      );
    } catch (err) {
      setError(err.message);
      if (err.status === 401) onLogout();
    } finally {
      setMessages((m) => m.filter((x) => !(x.id === tempBot.id && !x.content)).map((x) => (x.id === tempBot.id ? { ...x, streaming: false } : x)));
      setSending(false);
      refreshList().catch(() => {});
    }
  }

  function onKeyDown(e) {
    if (e.key === "Enter" && !e.shiftKey) send(e);
  }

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
      />
      <main className="chat">
        <header className="chat-header">
          <button className="icon-btn menu" onClick={() => setSidebarOpen(true)} aria-label="Open conversations">☰</button>
          <h1>AI Chatbot</h1>
          {health && !health.llmConfigured && <span className="badge warn" title="No GROQ_API_KEY on the server">demo mode</span>}
          {health?.llmConfigured && <span className="badge ok">{health.model}</span>}
        </header>

        <div className="messages" role="log" aria-live="polite">
          {messages.length === 0 && (
            <div className="empty">
              <h2>Hi {user.name.split(" ")[0]} 👋</h2>
              <p>Ask me anything. I remember the earlier messages in this conversation, and I show the intent and entities I detect.</p>
              <div className="suggestions">
                {["Explain how JWT authentication works", "Write a Python function to reverse a linked list", "My name is Akash and I live in Noida — what can you do?"].map((s) => (
                  <button key={s} onClick={() => setInput(s)}>{s}</button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m) => (
            <Message key={m.id} message={m} />
          ))}
          <div ref={endRef} />
        </div>

        {error && (
          <div className="error" role="alert">
            {error} <button onClick={() => setError("")} aria-label="Dismiss">×</button>
          </div>
        )}

        <form className="composer" onSubmit={send}>
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Message the assistant… (Enter to send, Shift+Enter for a new line)"
            rows={1}
            maxLength={4000}
            aria-label="Message"
          />
          <button type="submit" disabled={sending || !input.trim()}>{sending ? "…" : "Send"}</button>
        </form>
      </main>
    </div>
  );
}
