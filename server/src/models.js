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

const messageSchema = new mongoose.Schema(
  {
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: { type: String, required: true },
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

export const User = mongoose.models.User || mongoose.model("User", userSchema);
export const Conversation = mongoose.models.Conversation || mongoose.model("Conversation", conversationSchema);
