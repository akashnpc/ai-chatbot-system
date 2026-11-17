import { splitLong, splitSentences } from "./text.js";

/**
 * Structure-aware chunking.
 *
 * Input: { pages: [{ page, blocks: [{ type: "heading"|"paragraph"|"list"|"table", text, level?, rows?, items? }] }] }
 *
 *  - A heading always starts a new chunk and is remembered as the section path ("Results > Revenue").
 *  - Prose is split into sentences and packed up to ~`target` characters; a sentence is never cut (only a single
 *    sentence longer than `max` is split, at a word boundary).
 *  - The last sentence(s) of a chunk (<= `overlap` chars) are repeated at the start of the next chunk in the same
 *    section so an idea that straddles a boundary is still retrievable.
 *  - List items and table rows are atomic; a table that must be split repeats its header row in every chunk.
 *  - Each chunk records the first/last page it covers and its section path.
 */
export function chunkDocument(parsed, { target = 900, max = 1400, min = 250, overlap = 180 } = {}) {
  const chunks = [];
  const headings = []; // [{ level, text }]
  let cur = null;

  const section = () => headings.map((h) => h.text).join(" > ");

  function start(page, carry = []) {
    cur = { units: [...carry], page, pageEnd: page, section: section(), len: carry.reduce((n, u) => n + u.text.length + 1, 0), carried: carry.length };
  }

  function flush() {
    // A chunk that holds nothing but headings (a title followed directly by a sub-heading) carries no
    // information; its text already lives on in the section path of the chunks that follow.
    if (cur && cur.units.length > cur.carried && !cur.units.every((u) => u.heading)) {
      let text = "";
      cur.units.forEach((u, i) => {
        if (i === 0) text = u.text;
        else text += (u.sep || " ") + u.text;
      });
      chunks.push({ text: text.trim(), page: cur.page, pageEnd: cur.pageEnd, section: cur.section });
    }
    cur = null;
  }

  function add(unit, page, { carryable = true } = {}) {
    for (const piece of splitLong(unit.text, max)) {
      const u = { ...unit, text: piece };
      if (cur && cur.len + u.text.length + 1 > target && cur.len >= min) {
        const previous = cur;
        flush();
        // Overlap: repeat trailing sentences of the previous chunk (same section only).
        const carry = [];
        if (carryable && previous.section === section()) {
          let n = 0;
          for (let i = previous.units.length - 1; i >= 0 && previous.units[i].carryable; i--) {
            n += previous.units[i].text.length + 1;
            if (n > overlap) break;
            carry.unshift({ ...previous.units[i] });
          }
        }
        start(page, carry);
      }
      if (!cur) start(page);
      cur.units.push({ ...u, carryable });
      cur.len += u.text.length + 1;
      cur.pageEnd = page;
    }
  }

  for (const { page, blocks } of parsed.pages) {
    for (const block of blocks) {
      const text = (block.text || "").trim();
      if (block.type === "heading") {
        if (!text) continue;
        flush();
        const level = Math.min(Math.max(block.level || 1, 1), 6);
        while (headings.length && headings[headings.length - 1].level >= level) headings.pop();
        headings.push({ level, text });
        start(page);
        cur.units.push({ text, sep: " ", carryable: false, heading: true }); // keep the heading text at the top of its first chunk
        cur.len += text.length + 1;
        cur.carried = 0;
      } else if (block.type === "table") {
        flush();
        const rows = block.rows || text.split("\n");
        const header = rows[0];
        start(page);
        rows.forEach((row, i) => {
          if (cur.len + row.length + 1 > max && cur.len >= min) {
            flush();
            start(page);
            if (i > 0) {
              cur.units.push({ text: header, sep: "\n", carryable: false });
              cur.len += header.length + 1;
              cur.carried = 0;
            }
          }
          cur.units.push({ text: row, sep: "\n", carryable: false });
          cur.len += row.length + 1;
          cur.pageEnd = page;
        });
        flush();
      } else if (block.type === "list") {
        const items = block.items || text.split("\n");
        items.forEach((item, i) => add({ text: item, sep: "\n" }, page, { carryable: false }));
      } else {
        const sentences = splitSentences(text);
        sentences.forEach((s, i) => add({ text: s, sep: i === 0 && cur && cur.units.length ? "\n\n" : " " }, page));
      }
    }
  }
  flush();

  // Merge a tiny trailing chunk into its predecessor when they share a section and fit together.
  for (let i = chunks.length - 1; i > 0; i--) {
    const c = chunks[i];
    const p = chunks[i - 1];
    if (c.text.length < min && c.section === p.section && p.text.length + c.text.length + 2 <= max) {
      p.text += `\n\n${c.text}`;
      p.pageEnd = Math.max(p.pageEnd ?? 0, c.pageEnd ?? 0) || p.pageEnd;
      chunks.splice(i, 1);
    }
  }
  return chunks.filter((c) => c.text).map((c, index) => ({ ...c, index }));
}
