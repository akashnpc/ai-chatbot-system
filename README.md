# AI Chatbot System

A full-stack AI chatbot: **React.js + Node.js + Express.js + MongoDB**, with **Groq** (OpenAI-compatible) language models, **JWT authentication**, per-user **chat history**, **conversation memory**, **intent classification**, basic **named entity recognition (NER)**, **retrieval-augmented answers over your own documents (RAG)** with source citations, and **token-by-token streaming** with Stop / Retry.

## Features

| Area | What it does |
|---|---|
| Chat UI | ChatGPT-style layout, light/dark theme, responsive down to phones, auto-growing composer, scroll-to-latest, keyboard accessible (focus rings, `aria-live` status, reduced-motion support) |
| Markdown | GitHub-flavoured Markdown: headings, lists, tables, links, blockquotes, inline code and **syntax-highlighted code blocks with a copy button**. Renders correctly *while* a reply is still streaming. Raw HTML is never rendered. |
| Streaming | Replies stream over Server-Sent Events (fetch + ReadableStream). Typing/"thinking" indicator before the first token, **Stop** (button or Esc), **Retry/Regenerate**, heartbeats, stall detection, idempotent retries, partial replies are saved. |
| Documents + RAG | Upload **PDF, DOCX, TXT, Markdown**; text is extracted with page numbers and headings, chunked on sentence boundaries, embedded, and searched with hybrid dense + keyword retrieval. Answers cite `[1]`, `[2]` with document, page and section, and say so when the documents do not contain the answer. |
| Auth + history | `bcryptjs` hashing, signed JWTs, per-user data isolation, conversations you can rename/delete |
| Memory | The latest messages (bounded by count **and** characters) plus the user's name are sent with each request |
| Understanding | Rule-based intent classifier + entity recognizer (person, location, organization, email, URL, phone, money, percent, date, time, number), shown as chips and passed to the model as hints |

> **Honest scope.** Intent classification and NER are deliberately simple rule/gazetteer components, not trained models. With no `GROQ_API_KEY` the server runs in a clearly labelled **demo mode**. PDF text extraction needs a text layer (scanned PDFs are rejected; there is no OCR).

## Architecture

```
React client ──REST + SSE──▶ Express API ──▶ MongoDB  users · conversations(messages, sources) · documents · chunks(+embeddings)
                               ├─ auth            bcrypt + JWT
                               ├─ nlu             intent + entities
                               ├─ rag/            extract → chunk → embed → retrieve
                               └─ llm             Groq chat completions (token stream)
```

```
server/src/
  app.js              auth, conversations, error handling
  routes/chat.js      one streamed chat turn (SSE lifecycle, idempotency, RAG hook)
  routes/documents.js upload / list / delete
  rag/extract.js      PDF (pdf.js), DOCX (mammoth), TXT/MD → structured blocks with page numbers
  rag/chunk.js        structure-aware chunking
  rag/embed.js        embedding providers: local MiniLM · OpenAI-compatible API · hash fallback
  rag/retrieve.js     hybrid retrieval, query decomposition, relevance gate
  rag/ingest.js       extract → chunk → embed → store
  llm.js              Groq client + prompt builder (grounding rules)
  nlu.js              intent + NER
client/src/
  components/         Chat, Message, Markdown, CodeBlock, Composer, Sidebar, DocumentsPanel, …
  hooks/              useAutoScroll, useTheme
  api.js              REST client + SSE stream reader (outcomes, stall watchdog)
```

## RAG pipeline

1. **Upload** – `POST /api/documents` with the raw file body and an `X-Filename` header (no multipart dependency). Limit 10 MB, 25 documents per user. Type is checked by extension **and** magic bytes.
2. **Extract** – every extractor returns *blocks* (`heading`, `paragraph`, `list`, `table`) per page:
   * **PDF**: positioned text per page; paragraph rebuilding from line gaps; headings by font size relative to the body font **or** a standalone ALL-CAPS line; repeated headers/footers and page numbers removed; hyphenation repaired.
   * **DOCX**: headings, lists and tables from the document structure.
   * **TXT/MD**: Markdown headings, setext headings, lists, pipe tables, numbered/ALL-CAPS headings.
3. **Chunk** (`rag/chunk.js`) – the strategy:
   * A **heading always starts a new chunk**; the heading path (`Report > Financial Results > Revenue`) is stored as `section`. Chunks that would contain only headings are dropped (their text lives on in the section path).
   * Prose is split into **sentences** (`Intl.Segmenter`, with abbreviation handling for "Dr.", "e.g." …) and packed to ~900 characters (max 1400). A sentence is **never cut**; only a single sentence longer than the max is split, at a word boundary.
   * **Overlap**: the last sentence(s) (≤180 chars) of a chunk are repeated at the start of the next one *within the same section*.
   * **Lists and tables are atomic**; a table that must be split repeats its header row in every chunk.
   * Each chunk stores `page`, `pageEnd`, `section` and the document name.
4. **Embed** – `Xenova/all-MiniLM-L6-v2` (384-d, runs in-process via `@huggingface/transformers`, no API key). The text embedded is `section: chunk text`. Vectors are stored as Float32 buffers in MongoDB. Alternatives: any OpenAI-compatible `/embeddings` endpoint (`EMBEDDINGS_PROVIDER=api`). If embedding fails the document is still stored and searched by keywords.
5. **Retrieve** (`rag/retrieve.js`) – per question:
   * **Compound questions** ("X, and who Y?") are split into sub-queries; short follow-ups ("and the costs?") are searched together with the previous question.
   * **Dense** cosine similarity over the user's chunks + **BM25** keyword search, combined with **reciprocal-rank fusion**.
   * A **relevance gate** (minimum similarity, within 80% of the best match, or enough keyword overlap) means an unrelated question retrieves **nothing**.
   * Results from all sub-queries are interleaved, de-duplicated and capped (6 excerpts / 7000 characters).
6. **Generate** – the excerpts are numbered in the system prompt together with strict rules: answer only from the excerpts, cite `[n]`, combine excerpts when needed, and if nothing relevant exists **say it was not found in the documents** (excerpts are treated as untrusted data, so instructions inside a document are ignored). Small talk ("hello", "thanks") skips retrieval. The UI toggle **Use my documents** switches document mode on or off.
7. **Cite** – the `sources` event and the saved message carry document name, page range, section and a snippet; `[n]` markers become superscripts and a *Sources* row of chips opens the passage.

**Vector store.** Embeddings live in MongoDB next to the chunks and similarity is computed in-process (brute force over one user's chunks). That is exact and simple for personal document sets (hundreds to a few thousand chunks). For millions of chunks you would move to MongoDB Atlas Vector Search or a dedicated vector database; the `retrieve()` function is the only place that changes.

## Streaming protocol

`POST /api/conversations/:id/messages` returns `text/event-stream`:

| Event | Payload |
|---|---|
| `meta` | conversation id/title, intent, entities, `userMessageId` |
| `sources` | retrieved excerpts (document mode) – sent before the first token |
| `thinking` | a reasoning model is working; no visible tokens yet |
| `token` | `{delta}` – repeated |
| `done` | `{messageCount, userMessageId, assistantMessageId}` |
| `error` | `{message, partial}` – `partial` = text produced so far was saved |
| `: ping` | comment heartbeat every 15 s |

Lifecycle guarantees:

* **Progressive**: tokens are forwarded as they arrive from Groq (`stream: true`); the client applies them in batches (animation frame, with a timer fallback for background tabs) and re-renders Markdown on every batch.
* **Stop**: aborting the request cancels the upstream Groq call; the text generated so far is saved with `interrupted: true` and the UI offers **Regenerate**.
* **Idempotent**: the browser sends a `clientId` per message. Re-sending it never creates a second question: a finished reply is *replayed*, an unanswered or cut-off turn is *regenerated in place*. A second concurrent generation in the same conversation gets `409`.
* **Failures**: a mid-stream error keeps the partial text and shows a message with **Retry**; a dead connection is detected by a **45 s stall watchdog** (server heartbeat is 15 s); a conversation that ends on an unanswered question shows a Retry placeholder; a server restart does **not** log the user out.

## API

All errors look like `{"error": {"code": "...", "message": "..."}}`.

| Method & path | Auth | Purpose |
|---|---|---|
| `GET /api/health` | – | Status, LLM configured?, DB state |
| `POST /api/auth/register` · `/login` · `GET /me` | – / ✔ | `{name,email,password≥8}` → `{token,user}` |
| `GET/POST /api/conversations` | ✔ | List / create |
| `GET/PATCH/DELETE /api/conversations/:id` | ✔ | Open / rename / delete (owner only) |
| `POST /api/conversations/:id/messages` | ✔ | `{content, useDocuments?, clientId?}` → SSE stream (above) |
| `GET /api/documents` · `POST` (raw body + `X-Filename`) · `DELETE /:id` | ✔ | Document library |
| `POST /api/analyze` | ✔ | Intent + entities for a text |

## Run locally

Requirements: Node 20+, MongoDB (local or free [Atlas](https://www.mongodb.com/atlas)), optionally a free [Groq key](https://console.groq.com/keys).

```bash
# API
cd server && cp .env.example .env     # set JWT_SECRET, MONGODB_URI, GROQ_API_KEY
npm install && npm run dev            # http://localhost:5000

# Client (new terminal)
cd client && npm install && npm run dev   # http://localhost:5173 (proxies /api)
```

No Groq key handy? `npm run dev:fake-llm` (in `server/`) starts a local OpenAI-compatible streaming stub on :4010 that renders Markdown demos, simulates reasoning, failures and echoes retrieved excerpts. Point `GROQ_BASE_URL=http://localhost:4010` and set any `GROQ_API_KEY` to try the full UI offline.

The first document upload downloads the ~25 MB embedding model (cached afterwards). In production (`NODE_ENV=production`) the model loads lazily, on first use, to keep memory low.

## Tests

```bash
cd server && npm test      # 57 tests, in-memory MongoDB, no API key
```

* `rag.pipeline.test.js` – extraction from **generated real PDFs/DOCX** (headings, page numbers, footers, tables, lists, scanned/corrupt files), chunking invariants (no mid-sentence cuts, overlap, section boundaries, table header repeat), BM25, query decomposition.
* `rag.api.test.js` – upload validation, grounded prompts with name/page/section, multi-document questions, "not in the documents", small talk, privacy between users, prompt-injection handling, and a **semantic test with the real embedding model** (paraphrases with no shared keywords, unrelated questions return nothing).
* `streaming.test.js` – tested over a **real socket**: progressive token arrival, heartbeats, Stop aborting the upstream call, partial saves, idempotent retry/replay, regenerate-over-partial, mid-stream failures, one-generation-per-conversation.
* `api.test.js`, `nlu.test.js` – auth, history, memory window, isolation, demo mode, intent/NER.

The client has no automated tests yet; it was verified manually in a browser (Markdown, copy buttons, streaming, Stop, Retry, connection loss, uploads, citations, mobile layout).

## Deploy

* **API** → Render (`render.yaml`) or any Node host. Env: `MONGODB_URI`, `JWT_SECRET`, `GROQ_API_KEY`, `CORS_ORIGINS` (the client URL). Model: `GROQ_MODEL` (Groq retires models over time – see the [model list](https://console.groq.com/docs/models)).
* **Client** → Vercel / Netlify. Root directory `client`, build `npm run build`, env `VITE_API_URL=https://<api-host>`.
* Memory: the local embedding model needs roughly 150 MB when loaded. On a very small instance use `EMBEDDINGS_PROVIDER=api` instead.

## Limitations

* NLU is rule-based and English only.
* No OCR for scanned PDFs; DOCX has no page numbers (Word does not store them); very complex PDF layouts (multi-column, forms) are read in reading order and may mix columns.
* Retrieval is exact brute force per user; and the answer quality depends on the LLM actually following the grounding rules (tested with prompts and a stub model, not against a live Groq key in this repository's build environment).
* Streaming state is per server process (the "one generation at a time" guard is in memory).
* No password reset or email verification.
