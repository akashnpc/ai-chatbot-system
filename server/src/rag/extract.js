// Text extraction with structure. Every extractor returns
//   { pages: [{ page: number|null, blocks: [{ type, text, level?, items?, rows? }] }], pageCount }
// so the chunker can keep headings, lists, tables and page numbers.

export class ExtractError extends Error {
  constructor(message) {
    super(message);
    this.name = "ExtractError";
  }
}

const EXT_TYPES = { pdf: "pdf", docx: "docx", txt: "text", md: "text", markdown: "text", text: "text" };

export function detectType(filename, buffer) {
  const ext = (filename.split(".").pop() || "").toLowerCase();
  const type = EXT_TYPES[ext];
  if (!type) throw new ExtractError("Unsupported file type. Upload a PDF, DOCX, TXT or Markdown file.");
  const head = buffer.subarray(0, 5).toString("latin1");
  if (type === "pdf" && !head.startsWith("%PDF")) throw new ExtractError("This file is not a valid PDF.");
  if (type === "docx" && !(buffer[0] === 0x50 && buffer[1] === 0x4b)) throw new ExtractError("This file is not a valid DOCX document.");
  if (type === "text" && buffer.subarray(0, 4096).includes(0)) throw new ExtractError("This file is not a text file.");
  return type;
}

export async function extract(buffer, filename) {
  const type = detectType(filename, buffer);
  const parsed = type === "pdf" ? await extractPdf(buffer) : type === "docx" ? await extractDocx(buffer) : extractText(buffer.toString("utf8"));
  const chars = parsed.pages.reduce((n, p) => n + p.blocks.reduce((m, b) => m + (b.text || "").length, 0), 0);
  if (chars < 20) {
    throw new ExtractError(
      type === "pdf" ? "No extractable text found. This looks like a scanned PDF; OCR is not supported." : "The document contains no readable text."
    );
  }
  return { ...parsed, type };
}

// ---------- plain text / markdown ----------

const BULLET = /^\s*(?:[-*•–]|\d{1,3}[.)])\s+/;

export function extractText(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let para = [];
  let list = [];
  const flushPara = () => {
    if (para.length) blocks.push({ type: "paragraph", text: para.join(" ").replace(/\s+/g, " ").trim() });
    para = [];
  };
  const flushList = () => {
    if (list.length) blocks.push({ type: "list", items: list, text: list.join("\n") });
    list = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const md = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
    if (!trimmed) {
      flushPara();
      flushList();
    } else if (md) {
      flushPara();
      flushList();
      blocks.push({ type: "heading", level: md[1].length, text: md[2] });
    } else if (/^(={3,}|-{3,})$/.test(trimmed) && para.length === 1 && !list.length) {
      // setext heading: the previous line is the title
      blocks.push({ type: "heading", level: trimmed[0] === "=" ? 1 : 2, text: para[0] });
      para = [];
    } else if (BULLET.test(line)) {
      flushPara();
      list.push(trimmed.replace(BULLET, ""));
    } else if (/\|/.test(trimmed) && /^\s*\|?.+\|.+\|?\s*$/.test(trimmed)) {
      // pipe table: collect consecutive rows
      flushPara();
      flushList();
      const rows = [];
      while (i < lines.length && /\|/.test(lines[i])) {
        if (!/^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i])) rows.push(lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()).join(" | "));
        i++;
      }
      i--;
      blocks.push({ type: "table", rows, text: rows.join("\n") });
    } else {
      const looksLikeHeading =
        trimmed.length <= 70 && !/[.,;:!?]$/.test(trimmed) && (i === 0 || !lines[i - 1].trim()) && i + 1 < lines.length && !lines[i + 1].trim() &&
        (/^[A-Z0-9][A-Z0-9 &/-]{2,}$/.test(trimmed) || /^\d+(\.\d+)*\s+\p{Lu}/u.test(trimmed));
      if (looksLikeHeading) {
        flushPara();
        flushList();
        blocks.push({ type: "heading", level: /^\d+\.\d+/.test(trimmed) ? 2 : 1, text: trimmed });
      } else {
        flushList();
        para.push(trimmed);
      }
    }
  }
  flushPara();
  flushList();
  return { pages: [{ page: null, blocks }], pageCount: null };
}

// ---------- DOCX ----------

const entities = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const decode = (s) => s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (m) => entities[m]).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
const stripTags = (s) => decode(s.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

export function htmlToBlocks(html) {
  const blocks = [];
  // Tables first (cells contain <p>, which would otherwise be read as paragraphs).
  const tokens = [];
  const withoutTables = html.replace(/<table[\s\S]*?<\/table>/gi, (t) => {
    tokens.push(t);
    return `<tablemarker${tokens.length - 1}/>`;
  });
  const re = /<(h[1-6]|p|li)\b[^>]*>([\s\S]*?)<\/\1>|<tablemarker(\d+)\/>/gi;
  let m;
  let list = [];
  const flushList = () => {
    if (list.length) blocks.push({ type: "list", items: list, text: list.join("\n") });
    list = [];
  };
  while ((m = re.exec(withoutTables)) !== null) {
    if (m[3] !== undefined) {
      flushList();
      const rows = [...tokens[Number(m[3])].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
        .map((r) => [...r[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => stripTags(c[1])).join(" | "))
        .filter((r) => r.replace(/[|\s]/g, ""));
      if (rows.length) blocks.push({ type: "table", rows, text: rows.join("\n") });
      continue;
    }
    const tag = m[1].toLowerCase();
    const text = stripTags(m[2]);
    if (!text) continue;
    if (tag === "li") list.push(text);
    else {
      flushList();
      if (tag[0] === "h") blocks.push({ type: "heading", level: Number(tag[1]), text });
      else blocks.push({ type: "paragraph", text });
    }
  }
  flushList();
  return blocks;
}

async function extractDocx(buffer) {
  const mammoth = (await import("mammoth")).default;
  let html;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer }));
  } catch {
    throw new ExtractError("Could not read this DOCX file. It may be corrupted or password protected.");
  }
  return { pages: [{ page: null, blocks: htmlToBlocks(html) }], pageCount: null };
}

// ---------- PDF ----------

export async function extractPdf(buffer) {
  let pdfjs;
  try {
    pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  } catch {
    throw new ExtractError("PDF support is not available on this server.");
  }
  let doc;
  let task;
  try {
    task = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, isEvalSupported: false, disableFontFace: true, verbosity: 0 });
    doc = await task.promise;
  } catch (e) {
    throw new ExtractError(/password/i.test(e.message) ? "This PDF is password protected." : "Could not read this PDF. It may be corrupted.");
  }

  // Pass 1: positioned lines per page.
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const { items } = await page.getTextContent();
    const height = page.view[3] - page.view[1];
    const rows = [];
    for (const it of items) {
      if (!it.str || !it.str.trim()) continue;
      const size = Math.hypot(it.transform[2], it.transform[3]) || it.height || 10;
      const y = it.transform[5];
      const x = it.transform[4];
      let row = rows.find((r) => Math.abs(r.y - y) < Math.max(2, size * 0.4));
      if (!row) rows.push((row = { y, size: 0, parts: [] }));
      row.parts.push({ x, w: it.width, str: it.str, font: it.fontName });
      row.size = Math.max(row.size, size);
    }
    rows.sort((a, b) => b.y - a.y);
    const lines = rows.map((r) => {
      r.parts.sort((a, b) => a.x - b.x);
      let text = "";
      let prevEnd = null;
      for (const part of r.parts) {
        if (prevEnd !== null && part.x - prevEnd > r.size * 0.15 && !text.endsWith(" ") && !part.str.startsWith(" ")) text += " ";
        text += part.str;
        prevEnd = part.x + (part.w || 0);
      }
      return { text: text.replace(/\s+/g, " ").trim(), y: r.y, size: r.size, pageHeight: height };
    });
    pages.push({ page: p, lines: lines.filter((l) => l.text) });
    page.cleanup();
  }
  await task.destroy();

  // Body font size = the size carrying most characters.
  const weight = new Map();
  for (const { lines } of pages) for (const l of lines) weight.set(Math.round(l.size * 2) / 2, (weight.get(Math.round(l.size * 2) / 2) || 0) + l.text.length);
  const body = [...weight.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 10;

  // Repeating headers / footers / page numbers.
  const seen = new Map();
  const norm = (t) => t.toLowerCase().replace(/\d+/g, "#");
  for (const { lines } of pages) {
    new Set(lines.filter((l) => l.y < l.pageHeight * 0.1 || l.y > l.pageHeight * 0.9).map((l) => norm(l.text))).forEach((k) => seen.set(k, (seen.get(k) || 0) + 1));
  }
  const repeated = (l) => pages.length >= 3 && (l.y < l.pageHeight * 0.1 || l.y > l.pageHeight * 0.9) && seen.get(norm(l.text)) >= Math.max(3, pages.length * 0.5);
  const pageNumber = (l) => /^(page\s*)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?$/i.test(l.text) && (l.y < l.pageHeight * 0.1 || l.y > l.pageHeight * 0.9);

  const headingSizes = [...new Set(pages.flatMap((p) => p.lines.filter((l) => l.size >= body * 1.15 && l.text.length < 120).map((l) => Math.round(l.size * 2) / 2)))].sort((a, b) => b - a);

  // Pass 2: blocks.
  const out = pages.map(({ page, lines }) => {
    const blocks = [];
    let para = null;
    let list = null;
    let prev = null;
    const flush = () => {
      if (para) blocks.push({ type: "paragraph", text: para.join(" ").replace(/\s+/g, " ").trim() });
      if (list) blocks.push({ type: "list", items: list, text: list.join("\n") });
      para = list = null;
    };
    for (const l of lines) {
      if (repeated(l) || pageNumber(l)) continue;
      const rounded = Math.round(l.size * 2) / 2;
      const gap = prev ? prev.y - l.y : 0;
      const newPara = !prev || gap > Math.max(prev.size, l.size) * 1.75;
      const bySize = l.size >= body * 1.15 && l.text.length < 120 && !/[,;]$/.test(l.text);
      // Same-size section titles such as "WORK EXPERIENCE": a short ALL-CAPS line that stands on its own.
      const byCaps = !bySize && newPara && /^[A-Z][A-Z0-9 &/,-]{2,59}$/.test(l.text) && /[A-Z]{3}/.test(l.text);
      const isHeading = bySize || byCaps;
      if (isHeading) {
        flush();
        const level = bySize ? Math.min(headingSizes.indexOf(rounded) + 1 || 1, 4) : Math.min(headingSizes.length + 1, 4);
        const last = blocks[blocks.length - 1];
        if (last && last.type === "heading" && last.level === level && prev && Math.abs(prev.size - l.size) < 0.6) last.text += ` ${l.text}`; // wrapped title
        else blocks.push({ type: "heading", level, text: l.text });
      } else if (BULLET.test(l.text)) {
        if (para) flush();
        (list ||= []).push(l.text.replace(BULLET, ""));
      } else if (list && !newPara && l.text) {
        list[list.length - 1] += ` ${l.text}`; // wrapped bullet
      } else {
        if (list) flush();
        if (newPara && para) flush();
        if (para && para[para.length - 1].endsWith("-") && /^[a-z]/.test(l.text)) para[para.length - 1] = para[para.length - 1].slice(0, -1) + l.text; // de-hyphenate
        else (para ||= []).push(l.text);
      }
      prev = l;
    }
    flush();
    return { page, blocks };
  });
  return { pages: out, pageCount: doc.numPages };
}
