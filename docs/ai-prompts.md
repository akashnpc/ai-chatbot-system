# AI prompts and AI use

I used **Claude Code (Claude Sonnet 5.5)** as a pair programmer for this project. It wrote first drafts of code, tests and docs while I set the direction, and I reviewed, ran and corrected what it produced. Commits it contributed to carry a `Co-Authored-By: Claude` trailer. I am accountable for everything in this repository and need to be able to explain it.

## What the AI helped build (from the commit history)

- **Initial commit** — React + Express + MongoDB chatbot with Groq streaming, JWT auth, chat history, conversation memory, intent classification and NER.
- **Default model changed to `openai/gpt-oss-120b`** after Groq retired `llama-3.3-70b-versatile` (missing-model errors now reported clearly).
- **Phase 1:** ChatGPT-style UI with markdown, syntax highlighting and copy buttons.
- **Phase 2:** RAG pipeline (PDF/DOCX/TXT extraction, structure-aware chunking, embeddings, hybrid retrieval, cited answers).
- **Phase 3:** streaming lifecycle (Stop, Retry, idempotent turns, stall watchdog), docs and deploy config.

## Prompts

> **To fill in:** paste the actual messages I sent to Claude Code here, in order, grouped by task, including at least one that produced something wrong and what I changed afterwards. The list above is reconstructed from commit history and is **not** a verbatim record of my prompts.

## What I corrected

> **To fill in:** the places where the first draft was wrong and what I did about it.
