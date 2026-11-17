import { useEffect, useState } from "react";
import { api, setToken, hasToken } from "./api.js";
import useTheme from "./hooks/useTheme.js";
import AuthForm from "./components/AuthForm.jsx";
import Chat from "./components/Chat.jsx";

export default function App() {
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(hasToken());
  const [health, setHealth] = useState(null);
  const { theme, toggle } = useTheme();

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

  if (booting) return <div className="center muted" role="status">Loading…</div>;
  if (!user) return <AuthForm onAuth={onAuth} health={health} />;
  return <Chat user={user} onLogout={logout} health={health} theme={theme} onToggleTheme={toggle} />;
}
