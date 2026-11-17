// API base: empty in dev (Vite proxies /api), or the deployed backend URL via VITE_API_URL.
const BASE = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");

let token = null;
try {
  token = localStorage.getItem("token");
} catch {
  /* storage unavailable */
}

export function setToken(t) {
  token = t;
  try {
    if (t) localStorage.setItem("token", t);
    else localStorage.removeItem("token");
  } catch {
    /* ignore */
  }
}
export const hasToken = () => Boolean(token);

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(`${BASE}/api${path}`, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("Cannot reach the server. Please try again.", 0);
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data?.error?.message || `Request failed (${res.status})`, res.status);
  return data;
}

export const api = {
  register: (b) => request("/auth/register", { method: "POST", body: b }),
  login: (b) => request("/auth/login", { method: "POST", body: b }),
  me: () => request("/auth/me"),
  health: () => request("/health"),
  listConversations: () => request("/conversations"),
  createConversation: () => request("/conversations", { method: "POST" }),
  getConversation: (id) => request(`/conversations/${id}`),
  renameConversation: (id, title) => request(`/conversations/${id}`, { method: "PATCH", body: { title } }),
  deleteConversation: (id) => request(`/conversations/${id}`, { method: "DELETE" }),
  listDocuments: () => request("/documents"),
  deleteDocument: (id) => request(`/documents/${id}`, { method: "DELETE" }),
  /** Raw-body upload (no multipart): the server extracts, chunks and embeds the file before replying. */
  async uploadDocument(file) {
    let res;
    try {
      res = await fetch(`${BASE}/api/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(file.name) },
        body: file,
      });
    } catch {
      throw new ApiError("Cannot reach the server. Please try again.", 0);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(data?.error?.message || `Upload failed (${res.status})`, res.status);
    return data;
  },
};

/** Sends a message and streams the reply. Callbacks: onMeta, onToken, onError, onDone. */
export async function streamMessage(conversationId, content, { onMeta, onSources, onToken, onError, onDone }, signal, options = {}) {
  let res;
  try {
    res = await fetch(`${BASE}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ content, ...options }),
      signal,
    });
  } catch (e) {
    if (e.name === "AbortError") return;
    throw new ApiError("Cannot reach the server. Please try again.", 0);
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data?.error?.message || `Request failed (${res.status})`, res.status);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) !== -1) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (!event || !data) continue;
      const payload = JSON.parse(data);
      if (event === "meta") onMeta?.(payload);
      else if (event === "sources") onSources?.(payload.sources);
      else if (event === "token") onToken?.(payload.delta);
      else if (event === "error") onError?.(payload.message);
      else if (event === "done") onDone?.(payload);
    }
  }
}
