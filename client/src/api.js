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
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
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
  if (!res.ok) throw new ApiError(data?.error?.message || `Request failed (${res.status})`, res.status, data?.error?.code);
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

// Seconds of silence after which a stream is considered dead (server heartbeat is 15 s).
const STALL_MS = Number(import.meta.env.VITE_SSE_STALL_MS) || 45000;

/**
 * Sends a message and streams the reply (fetch + ReadableStream over Server-Sent Events).
 * Handlers: onMeta, onSources, onThinking, onToken, onError, onDone.
 * Resolves with the outcome so the UI can react precisely:
 *   "done"        the server finished and saved the reply
 *   "error"       the server reported a failure (onError was called; `partial` replies are kept)
 *   "aborted"     the user pressed Stop
 *   "interrupted" the connection dropped before a `done`/`error` event (retry with the same clientId is safe)
 * Rejects (ApiError) only when the request was refused before streaming began (401, 409 busy, 422 …).
 */
export async function streamMessage(conversationId, content, handlers, signal, options = {}) {
  const { onMeta, onSources, onThinking, onToken, onError, onDone } = handlers;
  // Our own controller lets the stall watchdog cancel the request without it looking like a user "Stop".
  const ac = new AbortController();
  const onUserAbort = () => ac.abort();
  if (signal?.aborted) return "aborted";
  signal?.addEventListener("abort", onUserAbort);
  let stalled = false;
  let lastByteAt = Date.now();
  // The server sends a heartbeat comment every 15 s, so 45 s of total silence means the connection is dead
  // (Wi-Fi drop, sleeping laptop, proxy holding a half-open socket) even though the browser has not noticed yet.
  const watchdog = setInterval(() => {
    if (Date.now() - lastByteAt > STALL_MS) {
      stalled = true;
      ac.abort();
    }
  }, 2000);
  const cleanup = () => {
    clearInterval(watchdog);
    signal?.removeEventListener("abort", onUserAbort);
  };

  let res;
  try {
    res = await fetch(`${BASE}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ content, ...options }),
      signal: ac.signal,
    });
  } catch (e) {
    cleanup();
    if (e.name === "AbortError" && !stalled) return "aborted";
    throw new ApiError("Cannot reach the server. Check your connection and try again.", 0);
  }
  if (!res.ok) {
    cleanup();
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data?.error?.message || `Request failed (${res.status})`, res.status, data?.error?.code);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let finished = null; // "done" | "error"
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      lastByteAt = Date.now(); // tokens and heartbeats both count as signs of life
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (!event || !data) continue; // ": ping" heartbeat comments
        let payload;
        try {
          payload = JSON.parse(data);
        } catch {
          continue;
        }
        if (event === "meta") onMeta?.(payload);
        else if (event === "sources") onSources?.(payload.sources);
        else if (event === "thinking") onThinking?.();
        else if (event === "token") onToken?.(payload.delta);
        else if (event === "error") {
          finished = "error";
          onError?.(payload.message, payload);
        } else if (event === "done") {
          finished = "done";
          onDone?.(payload);
        }
      }
    }
  } catch (e) {
    if (e.name === "AbortError" && !stalled) return finished || "aborted";
    return finished || "interrupted"; // network dropped (or stalled) mid-stream
  } finally {
    cleanup();
  }
  return finished || "interrupted"; // stream closed without a terminal event
}
