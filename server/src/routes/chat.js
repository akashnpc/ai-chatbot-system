import express from "express";
import { z } from "zod";
import { Document, User } from "../models.js";
import { analyze } from "../nlu.js";
import { buildPrompt, LlmError } from "../llm.js";
import { retrieve } from "../rag/retrieve.js";

const SOCIAL = ["greeting", "farewell", "thanks", "small_talk", "help"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * POST /api/conversations/:id/messages — one chat turn, streamed as Server-Sent Events.
 *
 *   event: meta      {conversationId, title, intent, confidence, entities, userMessageId, replayed?}
 *   event: sources   {sources}              (document mode only; sent before the first token)
 *   event: thinking  {}                     (the model is reasoning; no visible tokens yet)
 *   event: token     {delta}                (repeated)
 *   event: error     {message, partial}     (generation failed; partial=true when some text was already saved)
 *   event: done      {messageCount, userMessageId, assistantMessageId, replayed?}
 *   : ping                                  (comment heartbeat every 15 s so proxies keep the stream open)
 *
 * Lifecycle guarantees
 *   - Idempotent: the browser sends a `clientId` per message. Re-sending it (retry after a network drop) never
 *     creates a second user message: a finished reply is replayed, an unanswered message is answered again.
 *   - One generation at a time per conversation (409 otherwise).
 *   - If the user presses Stop (connection closed) or the model fails mid-way, the text produced so far is
 *     saved with `interrupted: true` instead of being lost.
 *   - Upstream generation is aborted as soon as the client disconnects, so no tokens are paid for needlessly.
 */
export function chatRoutes({ config, llm, embedder, requireAuth, chatLimiter, asyncH, loadOwned }) {
  const router = express.Router();
  const active = new Set(); // conversation ids with a generation in flight (single-process guard)

  const bodySchema = z.object({
    content: z.string().trim().min(1).max(config.maxMessageChars),
    useDocuments: z.boolean().optional(),
    clientId: z.string().regex(/^[\w-]{8,64}$/).optional(),
  });

  router.post(
    "/:id/messages",
    requireAuth,
    chatLimiter,
    asyncH(async (req, res) => {
      const { content, useDocuments, clientId } = bodySchema.parse(req.body);
      const conv = await loadOwned(req, res);
      if (!conv) return;
      const convKey = String(conv._id);

      // ---- idempotency ----
      let userMsg = clientId ? conv.messages.find((m) => m.role === "user" && m.clientId === clientId) : null;
      let replayOf = null;
      if (userMsg) {
        const at = conv.messages.indexOf(userMsg);
        const next = conv.messages[at + 1];
        if (next?.role === "assistant" && !next.interrupted) replayOf = next; // already answered: replay it
        else if (next?.role === "assistant") conv.messages.splice(at + 1, 1); // a cut-off partial reply: replace it with a fresh one
        if (!replayOf && at !== conv.messages.length - 1) {
          return res.status(409).json({ error: { code: "duplicate", message: "This message was already sent." } });
        }
      }
      if (!replayOf && active.has(convKey)) {
        return res.status(409).json({ error: { code: "busy", message: "A reply is already being generated for this conversation." } });
      }

      const analysis = analyze(content);
      if (!userMsg) {
        conv.messages.push({ role: "user", content, clientId, intent: analysis.intent, confidence: analysis.confidence, entities: analysis.entities });
        if (conv.messages.length === 1) conv.title = content.replace(/\s+/g, " ").slice(0, 60);
        await conv.save();
        userMsg = conv.messages[conv.messages.length - 1];
      }

      // ---- open the stream ----
      res.status(200).set({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no", // tell nginx-style proxies not to buffer
      });
      res.socket?.setNoDelay(true);
      res.flushHeaders?.();
      const send = (event, data) => {
        if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      const heartbeat = setInterval(() => !res.writableEnded && !res.destroyed && res.write(": ping\n\n"), config.sseHeartbeatMs);
      const ac = new AbortController();
      let clientGone = false;
      res.on("close", () => {
        clearInterval(heartbeat);
        if (!res.writableFinished) {
          clientGone = true;
          ac.abort();
        }
      });

      const idsOf = (assistant) => ({
        messageCount: conv.messages.length,
        userMessageId: String(userMsg._id),
        assistantMessageId: assistant ? String(assistant._id) : undefined,
      });
      send("meta", {
        conversationId: convKey,
        title: conv.title,
        intent: userMsg.intent ?? analysis.intent,
        confidence: userMsg.confidence ?? analysis.confidence,
        entities: userMsg.entities?.length ? userMsg.entities.map((e) => ({ type: e.type, text: e.text, start: e.start, end: e.end })) : analysis.entities,
        userMessageId: String(userMsg._id),
        replayed: replayOf ? true : undefined,
      });

      // ---- replay a finished reply (retry after a dropped connection) ----
      if (replayOf) {
        if (replayOf.sources?.length) send("sources", { sources: replayOf.sources.map((s) => s.toObject?.() ?? s) });
        send("token", { delta: replayOf.content });
        send("done", { ...idsOf(replayOf), replayed: true });
        clearInterval(heartbeat);
        return res.end();
      }

      // ---- generate ----
      active.add(convKey);
      let reply = "";
      let sources = null;
      let failure = null;
      try {
        // Document mode (RAG): retrieve excerpts for real questions; skip it for small talk.
        let rag = null;
        if (embedder && useDocuments !== false && !SOCIAL.includes(analysis.intent) && (await Document.exists({ user: req.userId }))) {
          // A very short follow-up ("and its price?") is searched together with the previous question.
          const prevQuestion = conv.messages.slice(0, conv.messages.indexOf(userMsg)).reverse().find((m) => m.role === "user")?.content;
          const query = content.split(/\s+/).length < 6 && prevQuestion ? `${prevQuestion} ${content}` : content;
          const { excerpts } = await retrieve({ userId: req.userId, query, embedder, topK: config.ragTopK, maxChars: config.ragContextChars });
          rag = { excerpts };
          sources = excerpts.map(({ text, ...s }) => s);
          send("sources", { sources });
        }

        if (!llm.configured) {
          // Honest demo mode: no LLM key is set, so show what the NLU layer detected.
          const demo =
            "⚠️ **Demo mode** — no language model API key (`GROQ_API_KEY`) is configured on this server, so I can't generate real answers yet.\n\n" +
            `Here is what my understanding layer detected in your message:\n- **Intent:** ${analysis.intent} (confidence ${analysis.confidence})\n- **Entities:** ` +
            (analysis.entities.length ? analysis.entities.map((e) => `${e.text} (${e.type})`).join(", ") : "none");
          for (const part of demo.match(/[\s\S]{1,24}/g)) {
            if (ac.signal.aborted) break;
            reply += part;
            send("token", { delta: part });
            await sleep(12);
          }
        } else {
          const user = await User.findById(req.userId);
          const prompt = buildPrompt({ history: conv.messages.slice(0, conv.messages.indexOf(userMsg) + 1), userName: user?.name, analysis, config, rag });
          for await (const delta of llm.stream(prompt, { signal: ac.signal })) {
            if (typeof delta !== "string") {
              send("thinking", {}); // reasoning model: nothing to show yet, but the request is alive
              continue;
            }
            reply += delta;
            send("token", { delta });
          }
        }
      } catch (err) {
        if (err.name !== "AbortError") {
          failure = err instanceof LlmError ? err.message : "Something went wrong generating a reply";
          if (!(err instanceof LlmError)) console.error("chat error:", err.message);
        }
      }

      // ---- persist whatever was produced, exactly once ----
      let saved = null;
      const interrupted = clientGone || Boolean(failure);
      try {
        if (reply.trim()) {
          conv.messages.push({ role: "assistant", content: reply, sources: sources?.length ? sources : undefined, interrupted: interrupted || undefined });
          await conv.save();
          saved = conv.messages[conv.messages.length - 1];
        }
      } catch (err) {
        console.error("could not save reply:", err.message);
        failure ||= "The reply could not be saved.";
      } finally {
        active.delete(convKey);
        clearInterval(heartbeat);
      }

      if (failure) send("error", { message: failure, partial: Boolean(saved) });
      else if (saved && !clientGone) send("done", idsOf(saved));
      res.end();
    })
  );

  return router;
}
