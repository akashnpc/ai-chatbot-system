import express from "express";
import mongoose from "mongoose";
import rateLimit from "express-rate-limit";
import { Document } from "../models.js";
import { deleteDocument, IngestError, ingestDocument } from "../rag/ingest.js";

const publicDoc = (d) => ({
  id: String(d._id),
  name: d.name,
  type: d.type,
  size: d.size,
  pageCount: d.pageCount ?? null,
  chunkCount: d.chunkCount,
  embedded: d.embedded,
  createdAt: d.createdAt,
});

const cleanName = (raw) => {
  let name = "";
  try {
    name = decodeURIComponent(String(raw || ""));
  } catch {
    name = String(raw || "");
  }
  return name.split(/[\\/]/).pop().replace(/[\u0000-\u001f]/g, "").trim().slice(0, 150);
};

/**
 * Document library for RAG. Upload is a raw body (no multipart dependency):
 *   POST /api/documents   headers: X-Filename: <url-encoded name>   body: file bytes
 */
export function documentRoutes({ config, embedder, requireAuth, asyncH }) {
  const router = express.Router();
  const uploadLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: config.nodeEnv === "test" ? 1000 : 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: "rate_limited", message: "Too many uploads. Try again later." } },
  });

  router.get(
    "/",
    requireAuth,
    asyncH(async (req, res) => {
      const docs = await Document.find({ user: req.userId }).sort({ createdAt: -1 }).lean();
      res.json({ documents: docs.map(publicDoc), limits: { maxBytes: config.maxUploadBytes, maxDocuments: config.maxDocsPerUser } });
    })
  );

  router.post(
    "/",
    requireAuth,
    uploadLimiter,
    express.raw({ type: () => true, limit: config.maxUploadBytes }),
    asyncH(async (req, res) => {
      const name = cleanName(req.headers["x-filename"]);
      if (!name) return res.status(422).json({ error: { code: "validation_error", message: "X-Filename header is required" } });
      if (!Buffer.isBuffer(req.body) || !req.body.length) {
        return res.status(422).json({ error: { code: "validation_error", message: "Empty file" } });
      }
      try {
        const { doc, embedError } = await ingestDocument({ userId: req.userId, filename: name, buffer: req.body, embedder, config });
        res.status(201).json({
          document: publicDoc(doc),
          warning: embedError ? "Stored, but semantic indexing failed; this document will only be searched by keywords." : undefined,
        });
      } catch (e) {
        if (e instanceof IngestError) return res.status(e.status).json({ error: { code: "invalid_document", message: e.message } });
        throw e;
      }
    })
  );

  router.delete(
    "/:id",
    requireAuth,
    asyncH(async (req, res) => {
      if (!mongoose.isValidObjectId(req.params.id) || !(await deleteDocument(req.userId, req.params.id))) {
        return res.status(404).json({ error: { code: "not_found", message: "Document not found" } });
      }
      res.status(204).end();
    })
  );

  return router;
}
