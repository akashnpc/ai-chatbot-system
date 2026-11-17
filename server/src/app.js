import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { z } from "zod";
import { User, Conversation } from "./models.js";
import { analyze } from "./nlu.js";
import { documentRoutes } from "./routes/documents.js";
import { chatRoutes } from "./routes/chat.js";

const isId = (id) => mongoose.isValidObjectId(id);

const registerSchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128),
});
const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(128),
});

const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function createApp({ config, llm, embedder }) {
  if (!config.jwtSecret || config.jwtSecret.length < 16) {
    throw new Error("JWT_SECRET must be set to a random string of at least 16 characters");
  }
  const app = express();
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(
    cors({
      origin(origin, cb) {
        if (!origin || config.corsOrigins.includes("*") || config.corsOrigins.includes(origin)) return cb(null, true);
        cb(new Error("Not allowed by CORS"));
      },
    })
  );
  app.use(express.json({ limit: "32kb" }));

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.nodeEnv === "test" ? 1000 : 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: "rate_limited", message: "Too many attempts. Try again later." } },
  });
  const chatLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: config.nodeEnv === "test" ? 1000 : 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: "rate_limited", message: "You are sending messages too quickly." } },
  });

  const sign = (user) =>
    jwt.sign({ sub: String(user._id) }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });
  const publicUser = (u) => ({ id: String(u._id), name: u.name, email: u.email });

  function requireAuth(req, res, next) {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: { code: "unauthorized", message: "Missing token" } });
    try {
      const payload = jwt.verify(token, config.jwtSecret);
      req.userId = payload.sub;
      next();
    } catch {
      res.status(401).json({ error: { code: "unauthorized", message: "Invalid or expired token" } });
    }
  }

  app.get("/api/health", (req, res) =>
    res.json({
      status: "ok",
      llmConfigured: llm.configured,
      model: llm.configured ? config.groqModel : null,
      database: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
    })
  );

  // ---- Auth ----
  app.post(
    "/api/auth/register",
    authLimiter,
    asyncH(async (req, res) => {
      const body = registerSchema.parse(req.body);
      if (await User.exists({ email: body.email })) {
        return res.status(409).json({ error: { code: "email_taken", message: "Email is already registered" } });
      }
      const passwordHash = await bcrypt.hash(body.password, 12);
      const user = await User.create({ name: body.name, email: body.email, passwordHash });
      res.status(201).json({ token: sign(user), user: publicUser(user) });
    })
  );

  app.post(
    "/api/auth/login",
    authLimiter,
    asyncH(async (req, res) => {
      const body = loginSchema.parse(req.body);
      const user = await User.findOne({ email: body.email });
      const ok = user && (await bcrypt.compare(body.password, user.passwordHash));
      if (!ok) return res.status(401).json({ error: { code: "invalid_credentials", message: "Invalid email or password" } });
      res.json({ token: sign(user), user: publicUser(user) });
    })
  );

  app.get(
    "/api/auth/me",
    requireAuth,
    asyncH(async (req, res) => {
      const user = await User.findById(req.userId);
      if (!user) return res.status(401).json({ error: { code: "unauthorized", message: "User no longer exists" } });
      res.json({ user: publicUser(user) });
    })
  );

  // ---- Conversations (chat history) ----
  const summary = (c) => ({
    id: String(c._id),
    title: c.title,
    updatedAt: c.updatedAt,
    messageCount: c.messages.length,
  });
  const detail = (c) => ({
    ...summary(c),
    messages: c.messages.map((m) => ({
      id: String(m._id),
      role: m.role,
      content: m.content,
      clientId: m.clientId,
      intent: m.intent,
      confidence: m.confidence,
      entities: m.entities || [],
      sources: m.sources || [],
      interrupted: m.interrupted || undefined,
      createdAt: m.createdAt,
    })),
  });

  app.get(
    "/api/conversations",
    requireAuth,
    asyncH(async (req, res) => {
      const list = await Conversation.find({ user: req.userId }, { messages: { $slice: 0 }, title: 1, updatedAt: 1 })
        .sort({ updatedAt: -1 })
        .limit(100)
        .lean();
      // $slice:0 hides the array, so fetch counts separately
      const counts = await Conversation.aggregate([
        { $match: { user: new mongoose.Types.ObjectId(req.userId) } },
        { $project: { n: { $size: "$messages" } } },
      ]);
      const byId = new Map(counts.map((c) => [String(c._id), c.n]));
      res.json({
        conversations: list.map((c) => ({
          id: String(c._id),
          title: c.title,
          updatedAt: c.updatedAt,
          messageCount: byId.get(String(c._id)) || 0,
        })),
      });
    })
  );

  app.post(
    "/api/conversations",
    requireAuth,
    asyncH(async (req, res) => {
      const conv = await Conversation.create({ user: req.userId });
      res.status(201).json({ conversation: detail(conv) });
    })
  );

  const loadOwned = async (req, res) => {
    if (!isId(req.params.id)) {
      res.status(404).json({ error: { code: "not_found", message: "Conversation not found" } });
      return null;
    }
    const conv = await Conversation.findOne({ _id: req.params.id, user: req.userId });
    if (!conv) res.status(404).json({ error: { code: "not_found", message: "Conversation not found" } });
    return conv;
  };

  app.get(
    "/api/conversations/:id",
    requireAuth,
    asyncH(async (req, res) => {
      const conv = await loadOwned(req, res);
      if (conv) res.json({ conversation: detail(conv) });
    })
  );

  app.patch(
    "/api/conversations/:id",
    requireAuth,
    asyncH(async (req, res) => {
      const { title } = z.object({ title: z.string().trim().min(1).max(120) }).parse(req.body);
      const conv = await loadOwned(req, res);
      if (!conv) return;
      conv.title = title;
      await conv.save();
      res.json({ conversation: summary(conv) });
    })
  );

  app.delete(
    "/api/conversations/:id",
    requireAuth,
    asyncH(async (req, res) => {
      if (!isId(req.params.id)) return res.status(404).json({ error: { code: "not_found", message: "Conversation not found" } });
      const r = await Conversation.deleteOne({ _id: req.params.id, user: req.userId });
      if (!r.deletedCount) return res.status(404).json({ error: { code: "not_found", message: "Conversation not found" } });
      res.status(204).end();
    })
  );

  // ---- Chat: stateless analysis helper (used by the UI to preview intent/entities) ----
  app.post("/api/analyze", requireAuth, (req, res) => {
    const { text } = z.object({ text: z.string().max(config.maxMessageChars) }).parse(req.body);
    res.json(analyze(text));
  });

  // ---- Documents (RAG library) ----
  if (embedder) app.use("/api/documents", documentRoutes({ config, embedder, requireAuth, asyncH }));

  // ---- Chat: one turn, streamed as Server-Sent Events (see routes/chat.js) ----
  app.use("/api/conversations", chatRoutes({ config, llm, embedder, requireAuth, chatLimiter, asyncH, loadOwned }));

  // ---- Errors ----
  app.use("/api", (req, res) => res.status(404).json({ error: { code: "not_found", message: "Route not found" } }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof z.ZodError) {
      return res.status(422).json({
        error: { code: "validation_error", message: err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") },
      });
    }
    if (err.type === "entity.too.large") {
      return res.status(413).json({ error: { code: "too_large", message: "The request is too large" } });
    }
    if (err.type === "entity.parse.failed") {
      return res.status(400).json({ error: { code: "bad_request", message: "Invalid request body" } });
    }
    if (err.message === "Not allowed by CORS") {
      return res.status(403).json({ error: { code: "cors", message: "Origin not allowed" } });
    }
    console.error("unhandled error:", err.stack || err.message);
    if (res.headersSent) return res.end();
    res.status(500).json({ error: { code: "internal", message: "Internal server error" } });
  });

  return app;
}
