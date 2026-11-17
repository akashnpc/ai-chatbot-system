import { Chunk, Document } from "../models.js";
import { dot, fromBuffer } from "./embed.js";
import { contentTerms } from "./text.js";

const RRF_K = 60;
const CANDIDATES = 20;
const RELATIVE_CUTOFF = 0.7; // within a sub-query, drop dense matches scoring below 70% of its best match
const MAX_SUBQUERIES = 3;

/** Okapi BM25 over the candidate chunks. Returns Map(chunkIndex -> score) for chunks matching at least one term. */
export function bm25(queryTerms, docsTerms, { k1 = 1.5, b = 0.75 } = {}) {
  const N = docsTerms.length;
  const avg = docsTerms.reduce((n, t) => n + t.length, 0) / (N || 1) || 1;
  const df = new Map();
  for (const t of new Set(queryTerms)) df.set(t, docsTerms.reduce((n, terms) => n + (terms.includes(t) ? 1 : 0), 0));
  const scores = new Map();
  docsTerms.forEach((terms, i) => {
    const tf = new Map();
    for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1);
    let score = 0;
    for (const q of new Set(queryTerms)) {
      const f = tf.get(q);
      if (!f) continue;
      const idf = Math.log(1 + (N - df.get(q) + 0.5) / (df.get(q) + 0.5));
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * terms.length) / avg));
    }
    if (score > 0) scores.set(i, score);
  });
  return scores;
}

/**
 * A compound question ("What was the revenue, and who is at risk of delays?") embeds as a blurry average of its
 * parts. Split it on "?", ";" and ", and <question word>" so each part is retrieved on its own, then merge.
 */
export function decompose(query) {
  const parts = query
    .split(/\?+\s+|;\s*|\s+(?:as well as|and also)\s+|,?\s+and\s+(?=(?:who|what|when|where|why|how|which|is|are|was|were|does|do|did|can|could)\b)/i)
    .map((s) => s.replace(/\?+$/, "").trim())
    .filter((s) => contentTerms(s).length >= 2);
  return parts.length >= 2 ? parts.slice(0, MAX_SUBQUERIES) : [query];
}

/**
 * Hybrid retrieval: dense (cosine over stored embeddings) + sparse (BM25), fused with reciprocal-rank fusion.
 * A chunk is only returned when it passes a relevance gate, so an unrelated question yields NO excerpts
 * (and the model is told to say the documents do not cover it) instead of the least-bad chunks.
 */
export async function retrieve({ userId, query, documentIds, embedder, topK = 6, maxChars = 7000 }) {
  const filter = { user: userId };
  if (documentIds?.length) filter.document = { $in: documentIds };
  const chunks = await Chunk.find(filter).select("+embedding").lean();
  if (!chunks.length) return { excerpts: [], searched: 0 };

  const terms = chunks.map((c) => contentTerms(c.text));
  const vectors = chunks.map((c) => (c.embedding ? fromBuffer(c.embedding) : null));
  const queries = decompose(query);

  let queryVectors = null;
  if (vectors.some(Boolean)) {
    try {
      queryVectors = await embedder.embed(queries);
    } catch (e) {
      console.error("query embedding failed:", e.message);
    }
  }

  // Ranked, gated chunk indexes for one (sub-)query.
  const rank = (q, qi) => {
    const queryTerms = contentTerms(q);
    const sem = vectors.map((v) => (v && queryVectors ? dot(queryVectors[qi], v) : null));
    const best = Math.max(0, ...sem.filter((s) => s !== null));
    const kw = queryTerms.length ? bm25(queryTerms, terms) : new Map();
    const matched = (i) => queryTerms.filter((t) => terms[i].includes(t)).length;

    const fused = new Map();
    sem.map((s, i) => [i, s]).filter(([, s]) => s !== null).sort((a, b) => b[1] - a[1]).slice(0, CANDIDATES)
      .forEach(([i], r) => fused.set(i, (fused.get(i) || 0) + 1 / (RRF_K + r + 1)));
    [...kw.entries()].sort((a, b) => b[1] - a[1]).slice(0, CANDIDATES)
      .forEach(([i], r) => fused.set(i, (fused.get(i) || 0) + 1 / (RRF_K + r + 1)));

    const need = queryTerms.length >= 3 ? 2 : 1;
    const keywordHit = (i) => matched(i) >= need && matched(i) / queryTerms.length >= 0.5;
    const denseHit = (i) => sem[i] !== null && sem[i] >= Math.max(embedder.minScore, best * RELATIVE_CUTOFF);
    return [...fused.entries()]
      .filter(([i]) => denseHit(i) || keywordHit(i))
      .sort((a, b) => b[1] - a[1])
      .map(([i]) => ({ i, score: sem[i] }));
  };

  const lists = queries.map(rank);
  // Interleave so every part of a compound question is represented, then drop duplicates.
  const merged = [];
  for (let r = 0; lists.some((l) => r < l.length); r++) for (const l of lists) if (r < l.length) merged.push(l[r]);

  const docNames = new Map((await Document.find({ user: userId }).select("name").lean()).map((d) => [String(d._id), d.name]));
  const excerpts = [];
  const seen = new Set();
  let used = 0;
  for (const { i, score } of merged) {
    const c = chunks[i];
    if (seen.has(i)) continue;
    if (excerpts.length >= topK || (excerpts.length && used + c.text.length > maxChars)) break;
    seen.add(i);
    used += c.text.length;
    excerpts.push({
      n: excerpts.length + 1,
      documentId: String(c.document),
      name: docNames.get(String(c.document)) || "document",
      page: c.page,
      pageEnd: c.pageEnd,
      section: c.section,
      score: Math.round((score ?? 0) * 1000) / 1000,
      text: c.text,
      snippet: c.text.replace(/\s+/g, " ").slice(0, 160),
    });
  }
  return { excerpts, searched: chunks.length, queries };
}
