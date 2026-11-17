// Lightweight, dependency-free natural language understanding:
//  - classifyIntent(): rule-based weighted intent classification
//  - extractEntities(): basic named entity recognition (regex + gazetteer + capitalisation heuristics)
// The results are stored with each message and passed to the LLM as hints.

const INTENT_RULES = [
  { intent: "greeting", patterns: [/^\s*(hi|hello|hey|hola|namaste|good (morning|afternoon|evening))\b/i], weight: 3 },
  { intent: "farewell", patterns: [/\b(bye|goodbye|see you|take care|good night|talk later)\b/i], weight: 3 },
  { intent: "thanks", patterns: [/\b(thanks|thank you|thx|appreciate it|cheers)\b/i], weight: 3 },
  {
    intent: "help",
    patterns: [/\b(help me|can you help|what can you do|how do (i|you) use|your (features|capabilities))\b/i, /^\s*help\b/i],
    weight: 2.5,
  },
  {
    intent: "coding",
    patterns: [
      /\b(code|function|bug|error|exception|stack ?trace|compile|debug|algorithm|regex|api|sql|query|python|javascript|java|react|node|express|mongodb|c#|html|css)\b/i,
      /```/,
    ],
    weight: 1.5,
  },
  { intent: "summarize", patterns: [/\b(summari[sz]e|tl;?dr|shorten|key points|in brief)\b/i], weight: 3 },
  { intent: "translate", patterns: [/\b(translate|in (hindi|french|spanish|german|english)|meaning of)\b/i], weight: 3 },
  {
    intent: "explain",
    patterns: [/\b(explain|what is|what are|what's|define|difference between|how does|why does|why is)\b/i],
    weight: 2,
  },
  { intent: "how_to", patterns: [/\b(how (do|can|to|should)|steps to|guide to|tutorial)\b/i], weight: 2 },
  { intent: "recommendation", patterns: [/\b(recommend|suggest|best|which (one|should)|should i)\b/i], weight: 2 },
  {
    intent: "creative_writing",
    patterns: [/\b(write (me )?(a|an) (poem|story|email|letter|essay|song|joke)|compose|draft)\b/i],
    weight: 3,
  },
  { intent: "calculation", patterns: [/\b(calculate|compute|solve|what is \d)/i, /\d+\s*[-+*/^%]\s*\d+/], weight: 2.5 },
  { intent: "small_talk", patterns: [/\b(how are you|who are you|what's up|tell me about yourself|your name)\b/i], weight: 2.5 },
];

export function classifyIntent(text) {
  const input = String(text || "");
  const scores = new Map();
  for (const rule of INTENT_RULES) {
    let hits = 0;
    for (const p of rule.patterns) if (p.test(input)) hits += 1;
    if (hits) scores.set(rule.intent, (scores.get(rule.intent) || 0) + hits * rule.weight);
  }
  if (scores.size === 0) {
    return { intent: input.trim().endsWith("?") ? "question" : "statement", confidence: 0.3 };
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const [intent, top] = ranked[0];
  const total = ranked.reduce((s, [, v]) => s + v, 0);
  const confidence = Math.round(Math.min(0.99, 0.4 + 0.6 * (top / total) * Math.min(1, top / 3)) * 100) / 100;
  return { intent, confidence };
}

const LOCATIONS = new Set(
  [
    "india", "delhi", "new delhi", "noida", "greater noida", "mumbai", "bangalore", "bengaluru", "hyderabad", "chennai",
    "kolkata", "pune", "jaunpur", "uttar pradesh", "lucknow", "usa", "united states", "london", "paris", "tokyo",
    "new york", "san francisco", "berlin", "singapore", "dubai", "canada", "australia", "germany", "france", "china",
  ].map((s) => s.toLowerCase())
);

const ORGANIZATIONS = new Set(
  [
    "google", "microsoft", "amazon", "apple", "meta", "openai", "anthropic", "groq", "github", "wipro", "infosys",
    "tcs", "ibm", "nvidia", "mongodb", "leetcode", "galgotias university", "ethara ai", "netflix", "tesla",
  ].map((s) => s.toLowerCase())
);

const MONTHS = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

const REGEX_ENTITIES = [
  { type: "EMAIL", re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { type: "URL", re: /\bhttps?:\/\/[^\s<>"')]+/g },
  { type: "PHONE", re: /(?<![\w.])(?:\+\d{1,3}[\s-]?)?\(?\d{3,5}\)?[\s-]?\d{3,5}(?:[\s-]?\d{3,5})?(?![\w.])/g, minDigits: 10 },
  { type: "MONEY", re: /(?:[$€£₹]|\b(?:rs\.?|inr|usd|eur)\s?)\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:k|m|million|billion|lakh|crore))?/gi },
  { type: "PERCENT", re: /\b\d+(?:\.\d+)?\s?%/g },
  { type: "DATE", re: new RegExp(`\\b(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}|\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTHS}(?:\\s+\\d{4})?|${MONTHS}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?|${MONTHS}\\s+\\d{4}|today|tomorrow|yesterday)\\b`, "gi") },
  { type: "TIME", re: /\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[ap]m)?\b|\b(?:1[0-2]|0?[1-9])\s?[ap]m\b/gi },
];

function overlaps(list, start, end) {
  return list.some((e) => start < e.end && end > e.start);
}

export function extractEntities(text) {
  const input = String(text || "");
  const found = [];

  for (const { type, re, minDigits } of REGEX_ENTITIES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(input)) !== null) {
      const value = m[0];
      if (minDigits && value.replace(/\D/g, "").length < minDigits) continue;
      const start = m.index;
      const end = start + value.length;
      if (!overlaps(found, start, end)) found.push({ type, text: value.trim(), start, end });
    }
  }

  // Gazetteer lookups (longest names first, case-insensitive).
  const lower = input.toLowerCase();
  const gaz = [
    ...[...LOCATIONS].map((n) => ({ n, type: "LOCATION" })),
    ...[...ORGANIZATIONS].map((n) => ({ n, type: "ORGANIZATION" })),
  ].sort((a, b) => b.n.length - a.n.length);
  for (const { n, type } of gaz) {
    let from = 0;
    for (;;) {
      const idx = lower.indexOf(n, from);
      if (idx === -1) break;
      const end = idx + n.length;
      const before = idx === 0 || /\W/.test(lower[idx - 1]);
      const after = end === lower.length || /\W/.test(lower[end]);
      if (before && after && !overlaps(found, idx, end)) {
        found.push({ type, text: input.slice(idx, end), start: idx, end });
      }
      from = end;
    }
  }

  // Person names: explicit introductions, then Title Case sequences not at sentence start.
  const intro = /\b(?:[Mm]y name is|[Ii] am|[Ii]'m|[Tt]his is|[Cc]all me)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})/g;
  let m;
  while ((m = intro.exec(input)) !== null) {
    const name = m[1];
    const start = m.index + m[0].length - name.length;
    const end = start + name.length;
    if (!overlaps(found, start, end)) found.push({ type: "PERSON", text: name, start, end });
  }
  const titleCase = /\b(?:Mr|Mrs|Ms|Dr|Prof)\.?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?/g;
  while ((m = titleCase.exec(input)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (!overlaps(found, start, end)) found.push({ type: "PERSON", text: m[0], start, end });
  }

  // Remaining plain numbers.
  const num = /(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g;
  while ((m = num.exec(input)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (!overlaps(found, start, end)) found.push({ type: "NUMBER", text: m[0], start, end });
  }

  return found.sort((a, b) => a.start - b.start).slice(0, 25);
}

export function analyze(text) {
  return { ...classifyIntent(text), entities: extractEntities(text) };
}
