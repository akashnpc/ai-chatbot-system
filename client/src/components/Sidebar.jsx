export default function Sidebar({ open, user, conversations, activeId, onNew, onOpen, onDelete, onRename, onLogout, onClose }) {
  return (
    <>
      {open && <div className="scrim" onClick={onClose} />}
      <aside className={`sidebar ${open ? "open" : ""}`}>
        <button className="new" onClick={onNew}>＋ New chat</button>
        <nav className="list" aria-label="Conversations">
          {conversations.length === 0 && <p className="muted small pad">No conversations yet.</p>}
          {conversations.map((c) => (
            <div key={c.id} className={`item ${c.id === activeId ? "active" : ""}`}>
              <button className="title" onClick={() => onOpen(c.id)} title={c.title}>{c.title}</button>
              <button
                className="icon-btn"
                aria-label={`Rename ${c.title}`}
                onClick={() => {
                  const t = window.prompt("Rename conversation", c.title);
                  if (t && t.trim()) onRename(c.id, t.trim());
                }}
              >✎</button>
              <button className="icon-btn" aria-label={`Delete ${c.title}`} onClick={() => onDelete(c.id)}>🗑</button>
            </div>
          ))}
        </nav>
        <div className="account">
          <div>
            <strong>{user.name}</strong>
            <div className="muted small">{user.email}</div>
          </div>
          <button className="link" onClick={onLogout}>Log out</button>
        </div>
      </aside>
    </>
  );
}
