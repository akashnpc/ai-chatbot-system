import "dotenv/config";

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

export function loadConfig(env = process.env) {
  return {
    port: num(env.PORT, 5000),
    mongoUri: env.MONGODB_URI || "mongodb://127.0.0.1:27017/ai-chatbot",
    jwtSecret: env.JWT_SECRET || "",
    jwtExpiresIn: env.JWT_EXPIRES_IN || "7d",
    groqApiKey: env.GROQ_API_KEY || "",
    groqModel: env.GROQ_MODEL || "openai/gpt-oss-120b",
    groqBaseUrl: env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
    corsOrigins: (env.CORS_ORIGINS || "http://localhost:5173")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    sseHeartbeatMs: num(env.SSE_HEARTBEAT_MS, 15000), // keep-alive comment on idle streams (reasoning pauses)
    maxMessageChars: num(env.MAX_MESSAGE_CHARS, 4000),
    // Conversation memory: how much history is sent to the model.
    memoryMaxMessages: num(env.MEMORY_MAX_MESSAGES, 20),
    memoryMaxChars: num(env.MEMORY_MAX_CHARS, 12000),
    nodeEnv: env.NODE_ENV || "development",
    // --- Documents / RAG ---
    embeddingsProvider: env.EMBEDDINGS_PROVIDER || "local", // local | api | hash
    embeddingsModel: env.EMBEDDINGS_MODEL || "Xenova/all-MiniLM-L6-v2",
    embeddingsApiUrl: env.EMBEDDINGS_API_URL || "",
    embeddingsApiKey: env.EMBEDDINGS_API_KEY || "",
    // Load the local model at startup? Default: yes in development, no in production, so a small host (e.g. 512 MB) only
  // pays the ~150 MB when someone actually uploads or searches documents. Set EMBEDDINGS_WARMUP=true/false to override.
  embeddingsWarmup: env.EMBEDDINGS_WARMUP ? env.EMBEDDINGS_WARMUP !== "false" : (env.NODE_ENV || "development") !== "production",
    hfCacheDir: env.HF_CACHE_DIR || "",
    maxUploadBytes: num(env.MAX_UPLOAD_BYTES, 10 * 1024 * 1024),
    maxDocsPerUser: num(env.MAX_DOCS_PER_USER, 25),
    maxChunksPerDoc: num(env.MAX_CHUNKS_PER_DOC, 1500),
    ragTopK: num(env.RAG_TOP_K, 6),
    ragContextChars: num(env.RAG_CONTEXT_CHARS, 7000),
  };
}
