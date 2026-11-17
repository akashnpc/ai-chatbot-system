import test from "node:test";
import assert from "node:assert/strict";
import { extract, extractText, htmlToBlocks, ExtractError, detectType } from "../src/rag/extract.js";
import { chunkDocument } from "../src/rag/chunk.js";
import { splitSentences, splitLong, contentTerms } from "../src/rag/text.js";
import { bm25, decompose } from "../src/rag/retrieve.js";
import { makeDocx, makePdf, NORTHWIND_PAGES, NOTES_TXT } from "./helpers/docs.js";

const flat = (parsed) => parsed.pages.flatMap((p) => p.blocks.map((b) => ({ ...b, page: p.page })));

test("PDF: per-page text, headings with levels, page numbers, footer removed", async () => {
  const parsed = await extract(await makePdf(NORTHWIND_PAGES), "report.pdf");
  assert.equal(parsed.type, "pdf");
  assert.equal(parsed.pageCount, 3);
  const blocks = flat(parsed);
  const h = (text) => blocks.find((b) => b.type === "heading" && b.text === text);
  assert.equal(h("Northwind Labs Annual Report 2025").level, 1);
  assert.equal(h("Financial Results").level, 2);
  assert.equal(h("Revenue").level, 3);
  assert.equal(h("Financial Results").page, 2);
  assert.equal(h("Risks and Outlook").page, 3);
  assert.ok(!blocks.some((b) => /Confidential/.test(b.text)), "repeating footer must be removed");
  const list = blocks.find((b) => b.type === "list");
  assert.equal(list.items.length, 3);
  assert.match(list.items[0], /^Launch the Terra-3/);
  const revenue = blocks.find((b) => b.type === "paragraph" && /18 percent/.test(b.text));
  assert.equal(revenue.page, 2);
  assert.ok(revenue.text.includes("4.2 million dollars, driven by"), "wrapped lines are re-joined into one paragraph");
});

test("PDF without text (scanned) and corrupt PDFs give clear errors", async () => {
  const blank = await makePdf([[]], { footer: false });
  await assert.rejects(extract(blank, "scan.pdf"), /scanned PDF/);
  await assert.rejects(extract(Buffer.from("%PDF-1.4 garbage"), "bad.pdf"), (e) => e instanceof ExtractError);
});

test("DOCX: headings, paragraphs, list and table rows are preserved", async () => {
  const parsed = await extract(await makeDocx(), "handbook.docx");
  const blocks = flat(parsed);
  assert.equal(blocks.find((b) => b.type === "heading" && b.text === "Employee Handbook").level, 1);
  assert.equal(blocks.find((b) => b.type === "heading" && b.text === "Leave Policy").level, 2);
  const table = blocks.find((b) => b.type === "table");
  assert.equal(table.rows[0], "Tenure | Vacation days per year | Carry-over limit");
  assert.ok(table.rows.includes("3-5 years | 22 | 8 days"));
  assert.equal(blocks.find((b) => b.type === "list").items.length, 3);
});

test("TXT/Markdown: headings, lists and structure", () => {
  const { pages } = extractText(NOTES_TXT);
  const blocks = pages[0].blocks;
  assert.deepEqual(blocks.filter((b) => b.type === "heading").map((b) => [b.level, b.text]), [[1, "Office Move Notes"], [2, "Parking"], [2, "IT checklist"]]);
  assert.equal(blocks.find((b) => b.type === "list").items.length, 3);
});

test("file validation: type, magic bytes", () => {
  assert.throws(() => detectType("virus.exe", Buffer.from("MZ")), /Unsupported/);
  assert.throws(() => detectType("fake.pdf", Buffer.from("hello world")), /not a valid PDF/);
  assert.throws(() => detectType("fake.docx", Buffer.from("hello world")), /not a valid DOCX/);
  assert.throws(() => detectType("bin.txt", Buffer.from([1, 2, 0, 3])), /not a text file/);
});

test("htmlToBlocks keeps cell text out of paragraphs and decodes entities", () => {
  const blocks = htmlToBlocks("<h1>A &amp; B</h1><p>Intro</p><table><tr><td><p>x</p></td><td>y</td></tr></table><ul><li>one</li><li>two</li></ul>");
  assert.deepEqual(blocks.map((b) => b.type), ["heading", "paragraph", "table", "list"]);
  assert.equal(blocks[0].text, "A & B");
  assert.equal(blocks[2].rows[0], "x | y");
});

// ---------- chunking ----------

const reportChunks = async () => chunkDocument(await extract(await makePdf(NORTHWIND_PAGES), "report.pdf"));

test("chunks carry page and section metadata", async () => {
  const chunks = await reportChunks();
  const revenue = chunks.find((c) => /18 percent/.test(c.text));
  assert.equal(revenue.page, 2);
  assert.match(revenue.section, /Financial Results > Revenue$/);
  const risks = chunks.find((c) => /chip supplier/.test(c.text));
  assert.equal(risks.page, 3);
  assert.match(risks.section, /Risks and Outlook/);
  assert.deepEqual(chunks.map((c) => c.index), chunks.map((_, i) => i));
});

test("chunks never cut a sentence in the middle", () => {
  const sentences = Array.from({ length: 60 }, (_, i) => `Sentence ${i + 1} explains one distinct idea about topic ${i + 1} in a complete way.`);
  const parsed = { pages: [{ page: 1, blocks: [{ type: "heading", level: 1, text: "Topic" }, { type: "paragraph", text: sentences.join(" ") }] }] };
  const chunks = chunkDocument(parsed, { target: 400, max: 600, min: 150, overlap: 130 });
  assert.ok(chunks.length > 4);
  for (const c of chunks) {
    assert.ok(c.text.length <= 600, `chunk too long: ${c.text.length}`);
    const body = c.text.replace(/^Topic\s+/, ""); // the heading text sits at the top of its first chunk
    for (const part of body.split(/(?<=\.)\s+/)) assert.match(part, /^Sentence \d+ explains one distinct idea about topic \d+ in a complete way\.$/);
  }
});

test("chunks overlap by whole sentences within a section", () => {
  const sentences = Array.from({ length: 30 }, (_, i) => `Fact number ${i + 1} is stated here clearly.`);
  const parsed = { pages: [{ page: 1, blocks: [{ type: "paragraph", text: sentences.join(" ") }] }] };
  const chunks = chunkDocument(parsed, { target: 300, max: 500, min: 100, overlap: 100 });
  for (let i = 1; i < chunks.length; i++) {
    const prevLast = chunks[i - 1].text.split(/(?<=\.)\s+/).pop();
    assert.ok(chunks[i].text.startsWith(prevLast) || chunks[i].text.includes(prevLast), "next chunk repeats the last sentence of the previous one");
  }
});

test("a new heading starts a new chunk and does not overlap across sections", () => {
  const parsed = {
    pages: [{ page: 1, blocks: [
      { type: "heading", level: 1, text: "Alpha" }, { type: "paragraph", text: "Alpha content is about apples and orchards." },
      { type: "heading", level: 1, text: "Beta" }, { type: "paragraph", text: "Beta content is about boats and harbours." },
    ] }],
  };
  const chunks = chunkDocument(parsed);
  assert.equal(chunks.length, 2);
  assert.ok(!chunks[1].text.includes("apples"));
  assert.equal(chunks[0].section, "Alpha");
  assert.equal(chunks[1].section, "Beta");
});

test("a large table is split by rows and repeats its header row", () => {
  const rows = ["Name | Qty | Notes", ...Array.from({ length: 80 }, (_, i) => `Item ${i} | ${i * 3} | some descriptive note for item ${i}`)];
  const chunks = chunkDocument({ pages: [{ page: 4, blocks: [{ type: "table", rows, text: rows.join("\n") }] }] }, { max: 600, min: 200 });
  assert.ok(chunks.length > 1);
  for (const c of chunks) {
    assert.ok(c.text.startsWith("Name | Qty | Notes"), "header repeated");
    assert.equal(c.page, 4);
  }
});

test("a single sentence longer than max is split on a word boundary, never mid-word", () => {
  const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
  const parts = splitLong(long, 500);
  assert.ok(parts.every((p) => p.length <= 500));
  assert.equal(parts.join(" "), long);
});

test("sentence splitting handles abbreviations and lowercase continuations", () => {
  const s = splitSentences("Dr. Raman joined in 2020. She leads R&D, e.g. the sensors team. We grew 18% in 2025!");
  assert.equal(s.length, 3);
  assert.match(s[0], /^Dr\. Raman/);
});

// ---------- keyword scoring ----------

test("BM25 ranks the chunk with rarer matching terms first", () => {
  const docs = ["revenue grew strongly this year", "the cat sat on the mat", "revenue revenue revenue growth", "costs rose"].map(contentTerms);
  const scores = bm25(contentTerms("revenue growth"), docs);
  const order = [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([i]) => i);
  assert.equal(order[0], 2);
  assert.ok(!scores.has(1));
});

test("no chunk consists of headings only", async () => {
  const chunks = await reportChunks();
  for (const c of chunks) assert.ok(c.text.replace(/\s+/g, " ").length > 60, `heading-only chunk: ${JSON.stringify(c.text)}`);
  // "Financial Results" sits directly above "Revenue": it must live on in the section path instead
  assert.ok(chunks.some((c) => /Financial Results > Revenue/.test(c.section)));
});

test("compound questions are decomposed; simple ones are not", () => {
  assert.deepEqual(decompose("How much money did the firm earn, and who is at risk of delaying deliveries?"), [
    "How much money did the firm earn,",
    "who is at risk of delaying deliveries",
  ].map((x) => x.replace(/,$/, "")));
  assert.equal(decompose("What are the revenue and costs?").length, 1);
  assert.equal(decompose("Who is the CEO?").length, 1);
  assert.equal(decompose("What was the total revenue in 2025? What were the operating costs in Pune?").length, 2);
});
