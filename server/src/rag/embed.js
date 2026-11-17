// Embedding providers behind one interface:  createEmbedder(config) -> { name, dims, minScore, embed(texts) }
//   local : sentence-transformers MiniLM (384-d) running in-process via @huggingface/transformers. Real semantic
//           embeddings, no API key, ~25 MB model downloaded on first use.
//   api   : any OpenAI-compatible /embeddings endpoint (EMBEDDINGS_API_URL / _KEY / _MODEL).
//   hash  : deterministic hashed bag-of-words. NOT semantic; used for tests and as an offline fallback.
// All vectors are L2-normalised, so cosine similarity is a plain dot product.

export class EmbeddingError extends Error {
  constructor(message) {
    super(message);
    this.name = "EmbeddingError";
  }
}

const normalise = (v) => {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
};

function hashEmbedder(dims = 256) {
  const hash = (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  };
  return {
    name: "hash",
    dims,
    minScore: 0.3,
    async embed(texts) {
      return texts.map((t) => {
        const v = new Float32Array(dims);
        const words = (String(t).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
        const grams = [...words, ...words.slice(1).map((w, i) => `${words[i]}_${w}`)];
        for (const g of grams) {
          const h = hash(g);
          v[h % dims] += h & 0x80000000 ? -1 : 1;
        }
        return normalise(v);
      });
    },
  };
}

function localEmbedder(config) {
  let pipePromise = null;
  let queue = Promise.resolve();
  const load = () => {
    pipePromise ||= (async () => {
      const { pipeline, env } = await import("@huggingface/transformers");
      if (config.hfCacheDir) env.cacheDir = config.hfCacheDir;
      return pipeline("feature-extraction", config.embeddingsModel, { dtype: "q8" });
    })().catch((e) => {
      pipePromise = null;
      throw new EmbeddingError(`Embedding model could not be loaded: ${e.message}`);
    });
    return pipePromise;
  };
  return {
    name: `local:${config.embeddingsModel}`,
    dims: 384,
    minScore: 0.25,
    warmup: load,
    embed(texts) {
      // ONNX sessions are not re-entrant: serialise calls.
      const run = queue.then(async () => {
        const pipe = await load();
        const out = [];
        for (let i = 0; i < texts.length; i += 16) {
          const res = await pipe(texts.slice(i, i + 16), { pooling: "mean", normalize: true });
          const [n, d] = res.dims;
          for (let r = 0; r < n; r++) out.push(Float32Array.from(res.data.subarray(r * d, (r + 1) * d)));
        }
        return out;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}

function apiEmbedder(config, fetchImpl = globalThis.fetch) {
  return {
    name: `api:${config.embeddingsModel}`,
    dims: null,
    minScore: 0.25,
    async embed(texts) {
      const out = [];
      for (let i = 0; i < texts.length; i += 32) {
        let res;
        try {
          res = await fetchImpl(`${config.embeddingsApiUrl.replace(/\/$/, "")}/embeddings`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.embeddingsApiKey}` },
            body: JSON.stringify({ model: config.embeddingsModel, input: texts.slice(i, i + 32) }),
          });
        } catch {
          throw new EmbeddingError("Could not reach the embeddings service");
        }
        if (!res.ok) throw new EmbeddingError(`Embeddings service error (${res.status})`);
        const json = await res.json();
        for (const d of json.data.sort((a, b) => a.index - b.index)) out.push(normalise(Float32Array.from(d.embedding)));
      }
      return out;
    },
  };
}

export function createEmbedder(config, fetchImpl) {
  switch (config.embeddingsProvider) {
    case "hash":
      return hashEmbedder();
    case "api":
      if (!config.embeddingsApiUrl) throw new Error("EMBEDDINGS_API_URL is required when EMBEDDINGS_PROVIDER=api");
      return apiEmbedder(config, fetchImpl);
    default:
      return localEmbedder(config);
  }
}

// ---- vector (de)serialisation for MongoDB Buffers ----
export const toBuffer = (f32) => Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
/** Accepts a Node Buffer or the BSON Binary that `.lean()` returns, and copies it into an aligned Float32Array. */
export function fromBuffer(value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value.buffer.subarray(0, value.position ?? value.buffer.length));
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}
export function dot(a, b) {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}
