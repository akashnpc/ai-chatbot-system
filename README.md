# AI Chatbot System

A full-stack AI chatbot: **React.js + Node.js + Express.js + MongoDB**, with **Groq** (OpenAI-compatible) language models, **JWT authentication**, per-user **chat history**, **conversation memory**, **intent classification**, basic **named entity recognition (NER)**, streaming (real-time) replies and a responsive UI.

## Features

| Resume requirement | Implementation |
|---|---|
| Full-stack app (React, Node, Express, MongoDB) | `client/` React (Vite) · `server/` Express + Mongoose |
| Groq/GPT-based language models | `server/src/llm.js` — Groq's OpenAI-compatible `/chat/completions` with token streaming (set `GROQ_BASE_URL` / `GROQ_MODEL` to use another OpenAI-compatible provider) |
| JWT authentication | `bcryptjs` password hashing (12 rounds), signed JWTs (7d), protected routes, per-user data isolation, rate-limited auth endpoints |
| Chat history management | Conversations stored per user in MongoDB; list, open, rename, delete |
| Contextual, personalised conversations | The most recent messages (bounded by count **and** characters) plus the user's name are sent with every request |
| Intent classification + basic NER | `server/src/nlu.js` — weighted rule-based intent classifier (greeting, coding, explain, how_to, summarize, …) and NER for person, location, organization, email, URL, phone, money, percent, date, time, number. Results are saved with each message, shown as chips in the UI and given to the LLM as hints |
| Responsive UI, real-time messaging, memory, multi-device | Mobile drawer layout, light/dark theme, Server-Sent-Events streaming with typing indicator |
| RESTful APIs | See below |

> **Honest scope:** intent classification and NER are deliberately simple, dependency-free, rule/gazetteer-based components (not trained models). They are fast and deterministic, and easy to swap for an ML model behind the same `analyze()` function.
> **No LLM key = demo mode:** if `GROQ_API_KEY` is not set, the server still runs and replies with a clearly-labelled demo message showing the detected intent/entities.

## Architecture

```
React client ──REST + SSE──▶ Express API ──▶ MongoDB (users, conversations+messages)
                               │  ├─ auth (bcrypt + JWT)
                               │  ├─ nlu.analyze()  → intent + entities
                               │  └─ llm.stream()   → Groq chat completions (token stream)
```

## API

All errors look like `{"error": {"code": "...", "message": "..."}}`.

| Method & path | Auth | Purpose |
|---|---|---|
| `GET /api/health` | – | Status, LLM configured?, DB state |
| `POST /api/auth/register` | – | `{name, email, password≥8}` → `{token, user}` |
| `POST /api/auth/login` | – | `{email, password}` → `{token, user}` |
| `GET /api/auth/me` | ✔ | Current user |
| `GET/POST /api/conversations` | ✔ | List / create |
| `GET/PATCH/DELETE /api/conversations/:id` | ✔ | Open / rename / delete (owner only) |
| `POST /api/conversations/:id/messages` | ✔ | `{content}` → SSE stream: `meta` (intent, entities), `token`*, `done` / `error` |
| `POST /api/analyze` | ✔ | Intent + entities for a text |

## Run locally

Requirements: Node 20+, a MongoDB instance (local or free [MongoDB Atlas](https://www.mongodb.com/atlas)), and optionally a free [Groq API key](https://console.groq.com/keys).

```bash
# 1. API
cd server
cp .env.example .env      # set JWT_SECRET, MONGODB_URI, GROQ_API_KEY
npm install
npm run dev               # http://localhost:5000

# 2. Client (new terminal)
cd client
npm install
npm run dev               # http://localhost:5173 (proxies /api to :5000)
```

## Tests

```bash
cd server && npm test
```

Uses the Node test runner with an in-memory MongoDB (`mongodb-memory-server`, downloaded on first run) and a fake LLM: auth flow, validation, token streaming, history persistence, conversation memory window, cross-user isolation, demo mode, LLM error handling, Groq stream parsing, plus unit tests for intent classification and NER.

## Deploy

* **API** → Render (`render.yaml` Blueprint) or any Node host. Env vars: `MONGODB_URI` (Atlas), `JWT_SECRET`, `GROQ_API_KEY`, `CORS_ORIGINS` (the client's URL).
* **Client** → Vercel / Netlify / GitHub Pages. Build `npm run build` in `client/`, with `VITE_API_URL=https://<your-api-host>` set at build time.

## Limitations

* NLU is rule-based (see above). English only.
* Replies stream over SSE; if the browser disconnects mid-reply, the partial reply is not saved.
* No password reset / email verification.
