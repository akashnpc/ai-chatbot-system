// Groq (OpenAI-compatible) chat completion client with streaming.
// `createLlm(config, fetchImpl)` returns { configured, stream(messages, {signal}) }.
// stream() is an async generator yielding text deltas.

export class LlmError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "LlmError";
    this.status = status;
  }
}

export function createLlm(config, fetchImpl = globalThis.fetch) {
  const configured = Boolean(config.groqApiKey);

  async function* stream(messages, { signal } = {}) {
    if (!configured) throw new LlmError("LLM is not configured", 503);

    let res;
    try {
      res = await fetchImpl(`${config.groqBaseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.groqApiKey}`,
        },
        body: JSON.stringify({
          model: config.groqModel,
          messages,
          stream: true,
          temperature: 0.6,
          max_tokens: 2048, // reasoning models spend part of this budget before the visible answer
        }),
        signal,
      });
    } catch (err) {
      if (err.name === "AbortError") throw err;
      throw new LlmError("Could not reach the language model service", 502);
    }

    if (!res.ok) {
      if (res.status === 429) throw new LlmError("The language model is rate limited. Try again shortly.", 429);
      if (res.status === 401) throw new LlmError("The language model API key was rejected", 502);
      if (res.status === 404) {
        throw new LlmError(`The language model "${config.groqModel}" was not found. Check the GROQ_MODEL setting.`, 502);
      }
      throw new LlmError(`Language model error (${res.status})`, 502);
    }

    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return;
        try {
          const delta = JSON.parse(data).choices?.[0]?.delta?.content;
          if (delta) yield delta;
        } catch {
          // ignore malformed keep-alive / partial lines
        }
      }
    }
  }

  return { configured, stream };
}

/** Builds the prompt: system instructions + analysis hints + bounded conversation memory. */
export function buildPrompt({ history, userName, analysis, config }) {
  const hints = [];
  if (analysis?.intent) hints.push(`Detected intent of the latest message: ${analysis.intent}.`);
  if (analysis?.entities?.length) {
    hints.push(
      "Detected entities: " + analysis.entities.map((e) => `${e.text} (${e.type})`).join(", ") + "."
    );
  }
  const system = [
    "You are a helpful, concise and friendly AI assistant inside a chat application.",
    userName ? `The user's name is ${userName}.` : "",
    "Use earlier messages in this conversation for context and keep answers accurate; say so when you are unsure.",
    "Format code in fenced markdown blocks.",
    hints.length ? `Understanding hints (may be imperfect): ${hints.join(" ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  // Conversation memory: keep the most recent messages within count and character budgets.
  const recent = history.slice(-config.memoryMaxMessages);
  const kept = [];
  let chars = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    chars += recent[i].content.length;
    if (chars > config.memoryMaxChars && kept.length > 0) break;
    kept.unshift({ role: recent[i].role, content: recent[i].content });
  }
  return [{ role: "system", content: system }, ...kept];
}
