import { Chunk, Document } from "../models.js";
import { chunkDocument } from "./chunk.js";
import { extract, ExtractError } from "./extract.js";
import { toBuffer } from "./embed.js";

export class IngestError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.name = "IngestError";
    this.status = status;
  }
}

/** extract -> chunk -> embed -> store. Returns the saved Document. Nothing is kept if any step fails. */
export async function ingestDocument({ userId, filename, buffer, embedder, config }) {
  if ((await Document.countDocuments({ user: userId })) >= config.maxDocsPerUser) {
    throw new IngestError(`You can store up to ${config.maxDocsPerUser} documents. Delete one first.`, 409);
  }
  let parsed;
  try {
    parsed = await extract(buffer, filename);
  } catch (e) {
    if (e instanceof ExtractError) throw new IngestError(e.message);
    throw e;
  }

  const chunks = chunkDocument(parsed);
  if (!chunks.length) throw new IngestError("The document contains no readable text.");
  if (chunks.length > config.maxChunksPerDoc) {
    throw new IngestError(`This document is too large (${chunks.length} chunks, limit ${config.maxChunksPerDoc}).`);
  }

  // Embed "section: text" so a chunk's heading context is part of its meaning. If the embedding backend is down the
  // document is still stored and stays searchable by keyword.
  let vectors = null;
  let embedError = null;
  try {
    vectors = await embedder.embed(chunks.map((c) => (c.section ? `${c.section}: ${c.text}` : c.text)));
  } catch (e) {
    embedError = e;
    console.error("embedding failed:", e.message);
  }

  const doc = await Document.create({
    user: userId,
    name: filename,
    type: parsed.type,
    size: buffer.length,
    pageCount: parsed.pageCount ?? undefined,
    chunkCount: chunks.length,
    embedded: Boolean(vectors),
    embeddingModel: vectors ? embedder.name : undefined,
  });
  try {
    await Chunk.insertMany(
      chunks.map((c, i) => ({
        user: userId,
        document: doc._id,
        index: c.index,
        text: c.text,
        page: c.page ?? undefined,
        pageEnd: c.pageEnd ?? undefined,
        section: c.section || undefined,
        embedding: vectors ? toBuffer(vectors[i]) : undefined,
      }))
    );
  } catch (e) {
    await Document.deleteOne({ _id: doc._id });
    await Chunk.deleteMany({ document: doc._id });
    throw e;
  }
  return { doc, embedError };
}

export async function deleteDocument(userId, id) {
  const r = await Document.deleteOne({ _id: id, user: userId });
  if (r.deletedCount) await Chunk.deleteMany({ document: id, user: userId });
  return r.deletedCount > 0;
}
