import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createLlm } from "../src/llm.js";

let mongod, app, config, seenPrompts;

const fakeLlm = {
  configured: true,
  async *stream(messages) {
    seenPrompts.push(messages);
    yield "Hello ";
    yield "world";
  },
};

before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  config = loadConfig({ JWT_SECRET: "test-secret-test-secret", NODE_ENV: "test", MEMORY_MAX_MESSAGES: "4" });
  seenPrompts = [];
  app = createApp({ config, llm: fakeLlm });
});

after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

async function register(email = "a@example.com") {
  const res = await request(app).post("/api/auth/register").send({ name: "Akash", email, password: "password123" });
  return res;
}

function parseSse(text) {
  return text
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const [e, d] = block.split("\n");
      return { event: e.replace("event: ", ""), data: JSON.parse(d.replace("data: ", "")) };
    });
}

test("health works without auth", async () => {
  const res = await request(app).get("/api/health");
  assert.equal(res.status, 200);
  assert.equal(res.body.llmConfigured, true);
});

test("register, duplicate, login, me", async () => {
  const r = await register("auth@example.com");
  assert.equal(r.status, 201);
  assert.ok(r.body.token);
  assert.equal(r.body.user.passwordHash, undefined);

  assert.equal((await register("auth@example.com")).status, 409);

  const bad = await request(app).post("/api/auth/login").send({ email: "auth@example.com", password: "wrong-pass" });
  assert.equal(bad.status, 401);

  const ok = await request(app).post("/api/auth/login").send({ email: "AUTH@example.com", password: "password123" });
  assert.equal(ok.status, 200);

  const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${ok.body.token}`);
  assert.equal(me.body.user.email, "auth@example.com");
});

test("validation: weak password and bad email rejected", async () => {
  const res = await request(app).post("/api/auth/register").send({ name: "x", email: "nope", password: "short" });
  assert.equal(res.status, 422);
});

test("protected routes need a valid token", async () => {
  assert.equal((await request(app).get("/api/conversations")).status, 401);
  assert.equal((await request(app).get("/api/conversations").set("Authorization", "Bearer junk")).status, 401);
});

test("chat: streams reply, stores intent/entities, persists history, titles conversation", async () => {
  const { body } = await register("chat@example.com");
  const auth = { Authorization: `Bearer ${body.token}` };
  const conv = (await request(app).post("/api/conversations").set(auth)).body.conversation;

  const res = await request(app)
    .post(`/api/conversations/${conv.id}/messages`)
    .set(auth)
    .send({ content: "Hello, my name is Akash Singh from Noida" })
    .buffer(true)
    .parse((r, cb) => {
      let data = "";
      r.on("data", (c) => (data += c));
      r.on("end", () => cb(null, data));
    });
  assert.equal(res.status, 200);
  const events = parseSse(res.body);
  assert.equal(events[0].event, "meta");
  assert.equal(events[0].data.intent, "greeting");
  assert.ok(events[0].data.entities.some((e) => e.type === "PERSON"));
  assert.equal(events.filter((e) => e.event === "token").map((e) => e.data.delta).join(""), "Hello world");
  assert.equal(events.at(-1).event, "done");

  const got = (await request(app).get(`/api/conversations/${conv.id}`).set(auth)).body.conversation;
  assert.equal(got.messages.length, 2);
  assert.equal(got.messages[1].content, "Hello world");
  assert.equal(got.messages[0].intent, "greeting");
  assert.match(got.title, /^Hello, my name is/);

  const list = (await request(app).get("/api/conversations").set(auth)).body.conversations;
  assert.equal(list.length, 1);
  assert.equal(list[0].messageCount, 2);
});

test("conversation memory: prompt includes earlier turns but is bounded", async () => {
  const { body } = await register("mem@example.com");
  const auth = { Authorization: `Bearer ${body.token}` };
  const conv = (await request(app).post("/api/conversations").set(auth)).body.conversation;
  seenPrompts.length = 0;
  for (const text of ["first", "second", "third", "fourth"]) {
    await request(app).post(`/api/conversations/${conv.id}/messages`).set(auth).send({ content: text });
  }
  const last = seenPrompts.at(-1);
  assert.equal(last[0].role, "system");
  const history = last.slice(1);
  assert.equal(history.length, 4); // MEMORY_MAX_MESSAGES = 4
  assert.equal(history.at(-1).content, "fourth");
  assert.ok(history.some((m) => m.content === "third"));
  assert.ok(!history.some((m) => m.content === "first"));
});

test("users cannot read, write or delete each other's conversations", async () => {
  const a = (await register("ua@example.com")).body;
  const b = (await register("ub@example.com")).body;
  const conv = (await request(app).post("/api/conversations").set({ Authorization: `Bearer ${a.token}` })).body.conversation;
  const bAuth = { Authorization: `Bearer ${b.token}` };
  assert.equal((await request(app).get(`/api/conversations/${conv.id}`).set(bAuth)).status, 404);
  assert.equal((await request(app).delete(`/api/conversations/${conv.id}`).set(bAuth)).status, 404);
  assert.equal((await request(app).post(`/api/conversations/${conv.id}/messages`).set(bAuth).send({ content: "hi" })).status, 404);
  assert.equal((await request(app).get("/api/conversations/not-an-id").set(bAuth)).status, 404);
});

test("rename and delete conversation", async () => {
  const { body } = await register("rd@example.com");
  const auth = { Authorization: `Bearer ${body.token}` };
  const conv = (await request(app).post("/api/conversations").set(auth)).body.conversation;
  const ren = await request(app).patch(`/api/conversations/${conv.id}`).set(auth).send({ title: "Renamed" });
  assert.equal(ren.body.conversation.title, "Renamed");
  assert.equal((await request(app).delete(`/api/conversations/${conv.id}`).set(auth)).status, 204);
  assert.equal((await request(app).get(`/api/conversations/${conv.id}`).set(auth)).status, 404);
});

test("message validation: empty and too long rejected", async () => {
  const { body } = await register("val@example.com");
  const auth = { Authorization: `Bearer ${body.token}` };
  const conv = (await request(app).post("/api/conversations").set(auth)).body.conversation;
  assert.equal((await request(app).post(`/api/conversations/${conv.id}/messages`).set(auth).send({ content: "   " })).status, 422);
  assert.equal(
    (await request(app).post(`/api/conversations/${conv.id}/messages`).set(auth).send({ content: "x".repeat(config.maxMessageChars + 1) })).status,
    422
  );
});

test("demo mode (no API key) replies honestly with the NLU analysis", async () => {
  const demoApp = createApp({ config, llm: createLlm({ ...config, groqApiKey: "" }) });
  const { body } = await request(demoApp).post("/api/auth/register").send({ name: "D", email: "demo@example.com", password: "password123" });
  const auth = { Authorization: `Bearer ${body.token}` };
  const conv = (await request(demoApp).post("/api/conversations").set(auth)).body.conversation;
  await request(demoApp).post(`/api/conversations/${conv.id}/messages`).set(auth).send({ content: "thanks" });
  const got = (await request(demoApp).get(`/api/conversations/${conv.id}`).set(auth)).body.conversation;
  assert.match(got.messages[1].content, /Demo mode/);
  assert.match(got.messages[1].content, /thanks/);
});

test("LLM failures are reported over the stream and no assistant message is stored", async () => {
  const failing = { configured: true, async *stream() { throw new (await import("../src/llm.js")).LlmError("rate limited", 429); } };
  const failApp = createApp({ config, llm: failing });
  const { body } = await request(failApp).post("/api/auth/register").send({ name: "F", email: "fail@example.com", password: "password123" });
  const auth = { Authorization: `Bearer ${body.token}` };
  const conv = (await request(failApp).post("/api/conversations").set(auth)).body.conversation;
  const res = await request(failApp).post(`/api/conversations/${conv.id}/messages`).set(auth).send({ content: "hi" });
  assert.match(res.text, /event: error/);
  const got = (await request(failApp).get(`/api/conversations/${conv.id}`).set(auth)).body.conversation;
  assert.equal(got.messages.length, 1);
});

test("Groq client parses streamed SSE chunks and maps errors", async () => {
  const sse = (lines) => new Response(new ReadableStream({ start(c) { for (const l of lines) c.enqueue(new TextEncoder().encode(l)); c.close(); } }), { status: 200 });
  const llm = createLlm(
    { groqApiKey: "k", groqModel: "m", groqBaseUrl: "http://x" },
    async () => sse(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n', 'data: {"choices":[{"delta":{"content":" there"}}]}\n\ndata: [DONE]\n'])
  );
  let out = "";
  for await (const d of llm.stream([{ role: "user", content: "x" }])) out += d;
  assert.equal(out, "Hi there");

  const limited = createLlm({ groqApiKey: "k", groqModel: "m", groqBaseUrl: "http://x" }, async () => new Response("", { status: 429 }));
  await assert.rejects(async () => { for await (const _ of limited.stream([])) { /* drain */ } }, /rate limited/);

  const gone = createLlm({ groqApiKey: "k", groqModel: "retired-model", groqBaseUrl: "http://x" }, async () => new Response("", { status: 404 }));
  await assert.rejects(async () => { for await (const _ of gone.stream([])) { /* drain */ } }, /"retired-model" was not found.*GROQ_MODEL/);
});
