import test from "node:test";
import assert from "node:assert/strict";
import { classifyIntent, extractEntities } from "../src/nlu.js";

test("intent: greeting, farewell, thanks", () => {
  assert.equal(classifyIntent("Hello there!").intent, "greeting");
  assert.equal(classifyIntent("ok bye, take care").intent, "farewell");
  assert.equal(classifyIntent("thanks a lot").intent, "thanks");
});

test("intent: coding, summarize, how_to, question, statement", () => {
  assert.equal(classifyIntent("I get an error in my python function").intent, "coding");
  assert.equal(classifyIntent("please summarize this article").intent, "summarize");
  assert.equal(classifyIntent("how do I bake bread").intent, "how_to");
  assert.equal(classifyIntent("is it going to rain?").intent, "question");
  assert.equal(classifyIntent("the sky is blue").intent, "statement");
});

test("intent confidence is within (0,1]", () => {
  const { confidence } = classifyIntent("hello");
  assert.ok(confidence > 0 && confidence <= 1);
});

test("NER: email, url, money, percent, date, time", () => {
  const text = "Mail me at a.b@example.com or visit https://example.org/x. Pay $1,200 by 12 March 2026 at 5:30 pm, 15% off.";
  const types = Object.fromEntries(extractEntities(text).map((e) => [e.type, e.text]));
  assert.equal(types.EMAIL, "a.b@example.com");
  assert.equal(types.URL, "https://example.org/x.");
  assert.equal(types.MONEY, "$1,200");
  assert.equal(types.PERCENT, "15%");
  assert.match(types.DATE, /12 March 2026/);
  assert.match(types.TIME, /5:30/);
});

test("NER: person, location, organization", () => {
  const ents = extractEntities("My name is Akash Singh and I study at Galgotias University in Noida, India");
  const by = (t) => ents.filter((e) => e.type === t).map((e) => e.text);
  assert.deepEqual(by("PERSON"), ["Akash Singh"]);
  assert.ok(by("ORGANIZATION").includes("Galgotias University"));
  assert.ok(by("LOCATION").includes("Noida"));
  assert.ok(by("LOCATION").includes("India"));
});

test("NER: entity offsets match the source text and do not overlap", () => {
  const text = "Call +91 83189 15434 on 2026-05-01, cost Rs. 500";
  const ents = extractEntities(text);
  for (const e of ents) assert.equal(text.slice(e.start, e.end).trim(), e.text);
  for (let i = 1; i < ents.length; i++) assert.ok(ents[i].start >= ents[i - 1].end);
  assert.ok(ents.some((e) => e.type === "PHONE"));
});

test("NER handles empty / non-string input", () => {
  assert.deepEqual(extractEntities(""), []);
  assert.deepEqual(extractEntities(undefined), []);
});
