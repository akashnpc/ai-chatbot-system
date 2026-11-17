// A tiny OpenAI/Groq-compatible streaming server for local development and tests (no API key, no network).
//   node scripts/fake-groq.js            -> http://localhost:4010   (point GROQ_BASE_URL at it, any GROQ_API_KEY)
// It streams canned replies token by token over SSE, honours client disconnects, and can echo retrieved
// document excerpts so the RAG pipeline can be checked end to end. It is NOT a language model.
import http from "node:http";

const PORT = Number(process.env.FAKE_GROQ_PORT || 4010);
const DELAY = Number(process.env.FAKE_DELAY_MS || 25);

const MARKDOWN_DEMO = `# Markdown showcase

Here is a **bold** statement, some *italic* text, \`inline code\` and a [link to Vercel](https://vercel.com).

## Lists

1. First numbered item
2. Second numbered item
   - nested bullet
   - another bullet

### Table

| Language | Typing | Use case |
|---|---|---|
| Python | dynamic | Data & AI |
| TypeScript | static | Web apps |
| Rust | static | Systems |

## Code

\`\`\`python
def reverse(head):
    prev = None
    while head:
        head.next, prev, head = prev, head, head.next
    return prev
\`\`\`

\`\`\`js
const sum = (a, b) => a + b; // arrow function
console.log(sum(2, 3));
\`\`\`

> A blockquote to finish.

Thanks for reading!`;

function pickReply(messages) {
  const system = messages.find((m) => m.role === "system")?.content || "";
  const last = [...messages].reverse().find((m) => m.role === "user")?.content || "";
  // Only parse the block after the marker: the rules above it also contain "[1]" examples.
  const ctx = system.includes("DOCUMENT EXCERPTS:") ? system.split("DOCUMENT EXCERPTS:").pop() : "";
  const excerpts = ctx.match(/\[(\d+)\] ([^\n]*)\n([\s\S]*?)(?=\n\n\[\d+\]|\n*$)/g);
  if (ctx) {
    if (ctx.includes("NO_RELEVANT_EXCERPTS")) {
      return "I couldn't find that in your uploaded documents.";
    }
    // Echo what the retriever supplied so tests can assert grounding.
    const lines = (excerpts || []).map((e) => `- ${e.replace(/\s+/g, " ").slice(0, 220)}`);
    return `Based on your documents:\n\n${lines.join("\n")}\n\nSources: ${(excerpts || []).map((e) => e.slice(0, 3)).join(" ")}`;
  }
  if (/fail-now/i.test(last)) return null; // simulate an upstream failure
  if (/markdown|table|code|showcase/i.test(last)) return MARKDOWN_DEMO;
  if (/long/i.test(last)) return Array.from({ length: 40 }, (_, i) => `Sentence number ${i + 1} of a long streamed answer.`).join(" ");
  return `You said: "${last.slice(0, 120)}". This reply is **streamed** token by token from the fake LLM server, so you can see \`Markdown\` render while it arrives.`;
}

const server = http.createServer(async (req, res) => {
  if (req.method !== "POST" || !req.url.endsWith("/chat/completions")) {
    res.writeHead(404).end();
    return;
  }
  let body = "";
  for await (const c of req) body += c;
  const { messages = [], stream } = JSON.parse(body || "{}");
  const reply = pickReply(messages);
  if (reply === null) {
    res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "simulated failure" } }));
    return;
  }
  if (!stream) {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message: { role: "assistant", content: reply } }] }));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  let closed = false;
  res.on("close", () => (closed = true));
  const last = [...messages].reverse().find((m) => m.role === "user")?.content || "";
  if (/think/i.test(last)) {
    // reasoning models stream `reasoning` deltas (no visible content) before the answer
    for (let i = 0; i < 6 && !closed; i++) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning: "hmm " } }] })}

`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  const tokens = reply.match(/\s*\S+|\s+/g) || [];
  for (const t of tokens) {
    if (closed) return;
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
    await new Promise((r) => setTimeout(r, DELAY));
  }
  res.write("data: [DONE]\n\n");
  res.end();
});

server.listen(PORT, () => console.log(`fake-groq listening on :${PORT}`));
