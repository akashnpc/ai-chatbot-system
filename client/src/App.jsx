import { useCallback, useEffect, useState } from "react";
import { api, setToken, hasToken } from "./api.js";
import useTheme from "./hooks/useTheme.js";
import AuthForm from "./components/AuthForm.jsx";
import Chat from "./components/Chat.jsx";

export default function App() {
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(hasToken());
  const [offline, setOffline] = useState(false);
  const [health, setHealth] = useState(null);
  const { theme, toggle } = useTheme();

  const boot = useCallback(() => {
    setOffline(false);
    api.health().then(setHealth).catch(() => {});
    if (!hasToken()) return setBooting(false);
    setBooting(true);
    api
      .me()
      .then((r) => setUser(r.user))
      .catch((e) => {
        // Only a rejected token ends the session. A network error or a restarting server must NOT log the user out.
        if (e.status === 401) setToken(null);
        else setOffline(true);
      })
      .finally(() => setBooting(false));
  }, []);

  useEffect(boot, [boot]);

  const onAuth = ({ token, user }) => {
    setToken(token);
    setUser(user);
  };
  const logout = () => {
    setToken(null);
    setUser(null);
  };

  if (booting) return <div className="center muted" role="status">Loading…</div>;
  if (offline) {
    return (
      <div className="center">
        <div className="auth" role="alert">
          <h1>Can't reach the server</h1>
          <p className="muted">It may be starting up (free hosting sleeps when idle, which can take up to a minute) or your connection dropped. You are still signed in.</p>
          <button type="button" onClick={boot} style={{ background: "var(--btn)", color: "var(--btn-fg)", border: 0, borderRadius: 10, padding: "11px 16px", fontWeight: 600 }}>Try again</button>
        </div>
      </div>
    );
  }
  if (!user) return <AuthForm onAuth={onAuth} health={health} />;
  return <Chat user={user} onLogout={logout} health={health} theme={theme} onToggleTheme={toggle} />;
}
