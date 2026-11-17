// Streaming behaviour is tested over a REAL socket (supertest buffers responses and would hide it).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createLlm, LlmError } from "../src/llm.js";
import { Conversation } from "../src/models.js";

let mongod, server, base, config, llmBehaviour, calls;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const llm = {
  configured: true,
  async *stream(messages, { signal } = {}) {
    calls.push({ messages, signal });
    yield* llmBehaviour(signal);
  },
};

before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  config = loadConfig({ JWT_SECRET: "test-secret-test-secret", NODE_ENV: "test", SSE_HEARTBEAT_MS: "60" });
  const app = createApp({ config, llm });
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  await mongoose.disconnect();
  await mongod.stop();
});

let n = 0;
async function setup() {
  const email = `s${++n}@example.com`;
  const reg = await request(base).post("/api/auth/register").send({ name: "S", email, password: "password123" });
  const auth = { Authorization: `Bearer ${reg.body.token}` };
  const conv = (await request(base).post("/api/conversations").set(auth)).body.conversation;
  calls = [];
  return { auth, id: conv.id };
}
const history = async ({ auth, id }) => (await request(base).get(`/api/conversations/${id}`).set(auth)).body.conversation.messages;

/** Sends a message and reads the SSE stream incrementally, recording when each event arrived. */
async function chat({ auth, id }, body, { abortAfterTokens } = {}) {
  const ac = new AbortController();
  const t0 = Date.now();
  const events = [];
  const res = await fetch(`${base}/api/conversations/${id}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth },
    body: JSON.stringify(body),
    signal: ac.signal,
  });
  if (!res.ok) return { status: res.status, events, json: await res.json() };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let tokens = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (block.startsWith(":")) {
          events.push({ event: "ping", at: Date.now() - t0 });
          continue;
        }
        const e = /^event: (.*)$/m.exec(block)?.[1];
        const d = /^data: (.*)$/m.exec(block)?.[1];
        if (e) events.push({ event: e, data: JSON.parse(d), at: Date.now() - t0 });
        if (e === "token" && ++tokens === abortAfterTokens) ac.abort();
      }
    }
  } catch (err) {
    if (err.name !== "AbortError") throw err;
  }
  return { status: res.status, events };
}
const of = (r, name) => r.events.filter((e) => e.event === name);
const text = (r) => of(r, "token").map((e) => e.data.delta).join("");

test("tokens reach the client progressively, not all at once, and the final reply is saved", async () => {
  const ctx = await setup();
  llmBehaviour = async function* () {
    for (const w of ["One ", "two ", "three ", "four ", "five"]) {
      yield w;
      await sleep(120);
    }
  };
  const r = await chat(ctx, { content: "count for me please", clientId: "client-0001" });
  const tokens = of(r, "token");
  assert.equal(text(r), "One two three four five");
  assert.ok(tokens[0].at < 300, `first token must arrive early (${tokens[0].at}ms)`);
  assert.ok(tokens.at(-1).at - tokens[0].at > 350, "tokens are spread over the generation time");
  assert.ok(tokens.every((t, i) => i === 0 || t.at >= tokens[i - 1].at));
  assert.equal(r.events.at(-1).event, "done");
  const saved = await history(ctx);
  assert.deepEqual(saved.map((m) => m.role), ["user", "assistant"]);
  assert.equal(saved[1].content, "One two three four five");
  assert.ok(!saved[1].interrupted);
  const done = of(r, "done")[0].data;
  assert.equal(done.userMessageId, saved[0].id);
  assert.equal(done.assistantMessageId, saved[1].id);
});

test("the stream stays open with heartbeats while the model is silent, and reasoning is signalled", async () => {
  const ctx = await setup();
  llmBehaviour = async function* () {
    yield { reasoning: true };
    await sleep(300);
    yield "answer";
  };
  const r = await chat(ctx, { content: "think about it", clientId: "client-0002" });
  assert.ok(of(r, "ping").length >= 2, "heartbeat comments keep the connection alive");
  assert.equal(of(r, "thinking").length, 1);
  assert.ok(of(r, "thinking")[0].at < of(r, "token")[0].at);
  assert.equal(text(r), "answer");
});

test("Stop: client disconnect aborts the upstream request and saves the partial reply as interrupted", async () => {
  const ctx = await setup();
  let upstreamAborted = false;
  llmBehaviour = async function* (signal) {
    signal.addEventListener("abort", () => (upstreamAborted = true));
    for (let i = 0; i < 50; i++) {
      if (signal.aborted) return;
      yield `w${i} `;
      await sleep(40);
    }
  };
  const r = await chat(ctx, { content: "write a long answer", clientId: "client-0003" }, { abortAfterTokens: 3 });
  assert.ok(of(r, "token").length >= 3);
  await sleep(400);
  assert.ok(upstreamAborted, "upstream generation was cancelled");
  const saved = await history(ctx);
  assert.equal(saved.length, 2);
  assert.equal(saved[1].interrupted, true);
  assert.match(saved[1].content, /^w0 w1 w2/);
  assert.ok(saved[1].content.split(" ").length < 20, "generation really stopped early");
});

test("retry after a stopped/cut-off reply regenerates it and replaces the partial (still no duplicate user message)", async () => {
  const ctx = await setup();
  llmBehaviour = async function* (signal) {
    for (let i = 0; i < 50 && !signal.aborted; i++) {
      yield `part${i} `;
      await sleep(40);
    }
  };
  await chat(ctx, { content: "write something long", clientId: "client-0011" }, { abortAfterTokens: 2 });
  await sleep(400);
  let saved = await history(ctx);
  assert.equal(saved[1].interrupted, true);

  llmBehaviour = async function* () {
    yield "The complete answer.";
  };
  const retry = await chat(ctx, { content: "write something long", clientId: "client-0011" });
  assert.equal(text(retry), "The complete answer.");
  assert.ok(!of(retry, "done")[0].data.replayed, "regenerated, not replayed");
  saved = await history(ctx);
  assert.deepEqual(saved.map((m) => [m.role, m.content, !!m.interrupted]), [
    ["user", "write something long", false],
    ["assistant", "The complete answer.", false],
  ]);
});

test("retry with the same clientId replays a finished reply: no duplicate messages, no second LLM call", async () => {
  const ctx = await setup();
  llmBehaviour = async function* () {
    yield "Hello ";
    yield "there";
  };
  const first = await chat(ctx, { content: "hi friend", clientId: "client-0004" });
  const second = await chat(ctx, { content: "hi friend", clientId: "client-0004" });
  assert.equal(text(second), text(first));
  assert.equal(of(second, "done")[0].data.replayed, true);
  assert.equal(calls.length, 1, "the model was called once");
  const saved = await history(ctx);
  assert.equal(saved.length, 2, "exactly one user message and one reply");
  assert.equal(of(second, "done")[0].data.assistantMessageId, saved[1].id);
});

test("retry after a failure before any token answers the SAME user message (no duplicate)", async () => {
  const ctx = await setup();
  llmBehaviour = async function* () {
    throw new LlmError("The language model is rate limited. Try again shortly.", 429);
  };
  const failed = await chat(ctx, { content: "explain tcp", clientId: "client-0005" });
  assert.match(of(failed, "error")[0].data.message, /rate limited/);
  assert.equal(of(failed, "error")[0].data.partial, false);
  assert.equal((await history(ctx)).length, 1, "only the user message exists");

  llmBehaviour = async function* () {
    yield "TCP is reliable.";
  };
  const retry = await chat(ctx, { content: "explain tcp", clientId: "client-0005" });
  assert.equal(text(retry), "TCP is reliable.");
  const saved = await history(ctx);
  assert.deepEqual(saved.map((m) => m.role), ["user", "assistant"]);
});

test("failure in the middle of a reply keeps the partial text, flagged as interrupted", async () => {
  const ctx = await setup();
  llmBehaviour = async function* () {
    yield "Half an ";
    yield "answer";
    throw new LlmError("Language model error (502)", 502);
  };
  const r = await chat(ctx, { content: "tell me something", clientId: "client-0006" });
  assert.equal(text(r), "Half an answer");
  const err = of(r, "error")[0].data;
  assert.equal(err.partial, true);
  assert.ok(!of(r, "done").length, "a failed reply is never reported as done");
  const saved = await history(ctx);
  assert.equal(saved[1].content, "Half an answer");
  assert.equal(saved[1].interrupted, true);
});

test("only one generation per conversation at a time", async () => {
  const ctx = await setup();
  llmBehaviour = async function* () {
    yield "slow ";
    await sleep(400);
    yield "reply";
  };
  const slow = chat(ctx, { content: "first question", clientId: "client-0007" });
  await sleep(120);
  const second = await chat(ctx, { content: "second question", clientId: "client-0008" });
  assert.equal(second.status, 409);
  assert.equal(second.json.error.code, "busy");
  assert.equal(text(await slow), "slow reply");
  assert.equal((await history(ctx)).length, 2, "the rejected message was not stored");
});

test("a clientId that already belongs to an older turn is rejected, and bad ids are validated", async () => {
  const ctx = await setup();
  llmBehaviour = async function* () {
    yield "ok";
  };
  await chat(ctx, { content: "one", clientId: "client-0009" });
  await chat(ctx, { content: "two", clientId: "client-0010" });
  // Turn one lost its reply (e.g. deleted/never saved) and a later turn exists: it must not be regenerated out of order.
  const doc = await Conversation.findById(ctx.id);
  doc.messages.splice(1, 1); // remove the reply to "one" -> [user one, user two, reply two]
  await doc.save();
  calls.length = 0;
  const dup = await chat(ctx, { content: "one", clientId: "client-0009" });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error.code, "duplicate");
  assert.equal(calls.length, 0, "no model call for a rejected duplicate");
  assert.equal((await history(ctx)).filter((m) => m.role === "user").length, 2);

  const bad = await chat(ctx, { content: "x", clientId: "no" });
  assert.equal(bad.status, 422);
});

test("the Groq client turns reasoning deltas into a single thinking signal", async () => {
  const body = [
    'data: {"choices":[{"delta":{"reasoning":"let me think"}}]}\n\n',
    'data: {"choices":[{"delta":{"reasoning":" more"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"Answer"}}]}\n\n',
    "data: [DONE]\n\n",
  ].map((s) => new TextEncoder().encode(s));
  const res = new Response(new ReadableStream({ start(c) { body.forEach((b) => c.enqueue(b)); c.close(); } }), { status: 200 });
  const real = createLlm({ groqApiKey: "k", groqModel: "m", groqBaseUrl: "http://x" }, async () => res);
  const out = [];
  for await (const d of real.stream([{ role: "user", content: "x" }])) out.push(d);
  assert.deepEqual(out, [{ reasoning: true }, "Answer"]);
});
