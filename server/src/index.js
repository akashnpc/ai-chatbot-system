import mongoose from "mongoose";
import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { createLlm } from "./llm.js";
import { createEmbedder } from "./rag/embed.js";

const config = loadConfig();
const llm = createLlm(config);

if (!config.jwtSecret) {
  console.error("JWT_SECRET is required. Copy .env.example to .env and set it.");
  process.exit(1);
}

await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 10000 });
console.log("MongoDB connected");

const embedder = createEmbedder(config);
if (config.embeddingsProvider === "local" && config.embeddingsWarmup) {
  // Load the embedding model in the background so the first upload/question is not slow; chat works meanwhile.
  embedder.warmup().then(
    () => console.log(`Embedding model ready (${embedder.name})`),
    (e) => console.error(e.message)
  );
}

const app = createApp({ config, llm, embedder });
app.listen(config.port, () => {
  console.log(`API listening on :${config.port} (LLM ${llm.configured ? `enabled: ${config.groqModel}` : "NOT configured - demo mode"})`);
});
