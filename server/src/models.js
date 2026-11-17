import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    passwordHash: { type: String, required: true },
  },
  { timestamps: true }
);

const entitySchema = new mongoose.Schema(
  { type: String, text: String, start: Number, end: Number },
  { _id: false }
);

const sourceSchema = new mongoose.Schema(
  { n: Number, documentId: String, name: String, page: Number, pageEnd: Number, section: String, score: Number, snippet: String },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: { type: String, required: true },
    clientId: { type: String, maxlength: 64 }, // idempotency key supplied by the browser for user messages
    interrupted: { type: Boolean }, // assistant reply that was stopped / cut off
    sources: { type: [sourceSchema], default: undefined }, // RAG citations for an assistant reply
    intent: { type: String },
    confidence: { type: Number },
    entities: { type: [entitySchema], default: undefined },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const conversationSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    title: { type: String, default: "New chat", maxlength: 120 },
    messages: { type: [messageSchema], default: [] },
  },
  { timestamps: true }
);
conversationSchema.index({ user: 1, updatedAt: -1 });

const documentSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    name: { type: String, required: true, maxlength: 200 },
    type: { type: String, enum: ["pdf", "docx", "text"], required: true },
    size: Number,
    pageCount: Number,
    chunkCount: { type: Number, default: 0 },
    embedded: { type: Boolean, default: true }, // false = stored without vectors (keyword search only)
    embeddingModel: String,
  },
  { timestamps: true }
);

// One row per chunk. `embedding` is a Float32 little-endian buffer (384 floats = 1.5 KB for MiniLM).
const chunkSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, required: true },
  document: { type: mongoose.Schema.Types.ObjectId, ref: "Document", required: true },
  index: Number,
  text: { type: String, required: true },
  page: Number,
  pageEnd: Number,
  section: String,
  embedding: { type: Buffer, select: false },
});
chunkSchema.index({ user: 1, document: 1, index: 1 });

export const Document = mongoose.models.Document || mongoose.model("Document", documentSchema);
export const Chunk = mongoose.models.Chunk || mongoose.model("Chunk", chunkSchema);
export const User =mongoose.models.User || mongoose.model("User", userSchema);
export const Conversation = mongoose.models.Conversation || mongoose.model("Conversation", conversationSchema);
