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
    groqModel: env.GROQ_MODEL || "llama-3.3-70b-versatile",
    groqBaseUrl: env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
    corsOrigins: (env.CORS_ORIGINS || "http://localhost:5173")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    maxMessageChars: num(env.MAX_MESSAGE_CHARS, 4000),
    // Conversation memory: how much history is sent to the model.
    memoryMaxMessages: num(env.MEMORY_MAX_MESSAGES, 20),
    memoryMaxChars: num(env.MEMORY_MAX_CHARS, 12000),
    nodeEnv: env.NODE_ENV || "development",
  };
}
