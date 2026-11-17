import { CloseIcon, MoonIcon, PencilIcon, PlusIcon, SunIcon, TrashIcon } from "./Icons.jsx";

export default function Sidebar({ open, user, conversations, activeId, onNew, onOpen, onDelete, onRename, onLogout, onClose, theme, onToggleTheme, children }) {
  return (
    <>
      {open && <div className="scrim" onClick={onClose} aria-hidden="true" />}
      <aside className={`sidebar${open ? " open" : ""}`} aria-label="Conversations and settings">
        <div className="side-top">
          <button className="new-chat" onClick={onNew}>
            <PlusIcon width={16} height={16} /> New chat
          </button>
          <button className="icon-btn close-side" onClick={onClose} aria-label="Close sidebar"><CloseIcon /></button>
        </div>

        <nav className="conv-list" aria-label="Chat history">
          {conversations.length === 0 && <p className="muted small pad">No conversations yet.</p>}
          {conversations.map((c) => (
            <div key={c.id} className={`conv${c.id === activeId ? " active" : ""}`}>
              <button className="conv-title" onClick={() => onOpen(c.id)} title={c.title} aria-current={c.id === activeId ? "page" : undefined}>
                {c.title}
              </button>
              <button
                className="icon-btn"
                aria-label={`Rename ${c.title}`}
                onClick={() => {
                  const t = window.prompt("Rename conversation", c.title);
                  if (t && t.trim()) onRename(c.id, t.trim());
                }}
              >
                <PencilIcon width={15} height={15} />
              </button>
              <button className="icon-btn" aria-label={`Delete ${c.title}`} onClick={() => onDelete(c.id)}>
                <TrashIcon width={15} height={15} />
              </button>
            </div>
          ))}
        </nav>

        {children}

        <div className="account">
          <div className="who">
            <strong>{user.name}</strong>
            <span className="muted small">{user.email}</span>
          </div>
          <button className="icon-btn" onClick={onToggleTheme} aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} title="Toggle theme">
            {theme === "dark" ? <SunIcon /> : <MoonIcon />}
          </button>
          <button className="link" onClick={onLogout}>Log out</button>
        </div>
      </aside>
    </>
  );
}
