// Shared text helpers for the RAG pipeline: tokenising for keyword search and sentence splitting for chunking.

const STOPWORDS = new Set(
  ("a an and are as at be been but by can could did do does for from had has have how i if in into is it its of on or " +
    "our shall should so than that the their them then there these they this those to was we were what when where which " +
    "who whom why will with would you your about above after again all also am any because before being below between " +
    "both during each few further he her here hers him his me more most my no nor not now off once only other out over " +
    "own same she some such too under until up very tell please give show").split(" ")
);

function stem(t) {
  if (t.length > 4 && t.endsWith("ies")) return t.slice(0, -3) + "y";
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") && !t.endsWith("us")) return t.slice(0, -1);
  return t;
}

/** Lower-cased, lightly stemmed word tokens (unicode aware). Keeps numbers; drops one-letter words. */
export function tokenize(text) {
  const tokens = String(text || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return tokens.filter((t) => t.length > 1 || /\d/.test(t)).map(stem);
}

/** Tokens without stop words: what a keyword search should actually match on. */
export function contentTerms(text) {
  return tokenize(text).filter((t) => !STOPWORDS.has(t));
}

const segmenter = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter("en", { granularity: "sentence" }) : null;

/** Splits prose into sentences without cutting inside them. Very short fragments are glued to the previous one. */
export function splitSentences(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const raw = segmenter ? [...segmenter.segment(clean)].map((s) => s.segment.trim()) : clean.split(/(?<=[.!?])\s+/);
  const ABBREV = /\b(?:Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|vs|etc|Fig|Figs|No|Nos|Inc|Ltd|Co|approx|Eq)\.$/;
  const out = [];
  let prefix = "";
  for (let s of raw) {
    if (!s) continue;
    if (prefix) {
      s = `${prefix} ${s}`; // "Dr." + "Raman joined…": an abbreviation never ends a sentence
      prefix = "";
    }
    if (ABBREV.test(s)) {
      prefix = s;
      continue;
    }
    if (out.length && (s.length < 20 || /^[a-z(]/.test(s)) && out[out.length - 1].length + s.length < 600) {
      out[out.length - 1] += ` ${s}`; // "e.g." / "Fig. 3" / lowercase continuations are not real sentence starts
    } else out.push(s);
  }
  if (prefix) out.push(prefix);
  return out;
}

/** Hard-splits one over-long unit (e.g. a table row or a run-on sentence) at word boundaries, never mid-word. */
export function splitLong(text, max) {
  if (text.length <= max) return [text];
  const parts = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(" ", max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}
