import { z } from "zod";

export const SOURCE_ID = "live-crdt-doc";
export const RESOURCE_URI = "ui://live-doc/mcp-app.html";
export const SAMPLE_PROMPT = "What am I highlighting? Tighten the highlighted text while I keep editing.";
export const DEFAULT_DOC_ID = "mcp-realtime-sep.md";

export const docId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/)
  .describe("Document file name, e.g. mcp-realtime-sep.md");
const offset = z.number().int().nonnegative().describe("Zero-based UTF-16 offset");
const text = z.string().max(100_000).describe("New text, including an empty string to delete");
const peerId = z.string().min(1).max(128);
const encodedPosition = z.base64().min(4).max(512);
const encodedUpdate = z.base64().min(4).max(2_000_000);
const actor = z.enum(["human", "collaborator", "agent"]);

const edits = {
  replace_selection: z.object({
    text, selectionConnectionId: peerId.optional(),
    expectedText: z.string().min(1).optional().describe("Only replace if the active selection still contains this exact text"),
  }),
  replace_match: z.object({
    text, match: z.string().min(1).max(100_000).describe("Exact, unique text to replace"),
  }),
  insert: z.object({ text, offset }),
  replace_range: z.object({ text, start: offset, end: offset, expectedText: z.string().optional() }),
};

export const editInput = z.discriminatedUnion("operation", [
  edits.replace_selection.extend({ operation: z.literal("replace_selection"), docId: docId.optional() }),
  edits.replace_match.extend({ operation: z.literal("replace_match"), docId: docId.optional() }),
  edits.insert.extend({ operation: z.literal("insert"), docId: docId.optional() }),
  edits.replace_range.extend({ operation: z.literal("replace_range"), docId: docId.optional() }),
]);
export type DocEdit = z.infer<typeof editInput>;

const request = {
  requestId: peerId.optional().describe("Set by the host. The server answers with doc:ack or doc:error carrying the same ID."),
};

export const docClientMessage = z.discriminatedUnion("type", [
  z.object({ ...request, type: z.literal("doc:sync_request"), stateVector: encodedUpdate.optional(), docId: docId.optional() }),
  z.object({ ...request, type: z.literal("doc:yjs_update"), docId, update: encodedUpdate, actor: actor.optional() }),
  z.object({ ...request, type: z.literal("doc:switch_doc"), docId, create: z.boolean().optional() }),
  z.object({
    ...request, type: z.literal("doc:cursor"), docId, anchor: offset, head: offset,
    relativeAnchor: encodedPosition.optional(), relativeHead: encodedPosition.optional(), actor: actor.optional(),
  }),
  edits.replace_selection.extend({ ...request, type: z.literal("doc:replace_selection"), docId: docId.optional() }),
  edits.replace_match.extend({ ...request, type: z.literal("doc:replace_match"), docId: docId.optional() }),
  edits.insert.extend({ ...request, type: z.literal("doc:insert"), docId: docId.optional() }),
  edits.replace_range.extend({ ...request, type: z.literal("doc:replace_range"), docId: docId.optional() }),
]);
export type DocClientMessage = z.infer<typeof docClientMessage>;

export const docSummary = z.object({
  docId, language: z.enum(["markdown", "typescript", "text"]), lineCount: z.number(), characterCount: z.number(),
});
export type DocSummary = z.infer<typeof docSummary>;

export const docPresence = z.object({
  connectionId: peerId, actor, name: z.string(), color: z.string(), docId,
  anchor: offset, head: offset, line: z.number(), column: z.number(),
  selectionStart: offset, selectionEnd: offset, selectedText: z.string(),
  surroundingContext: z.string(), updatedAt: z.number(),
  relativeAnchor: encodedPosition, relativeHead: encodedPosition,
});
export type DocPresence = z.infer<typeof docPresence>;

const catalog = z.array(docSummary);
const presence = z.array(docPresence);
export const docServerMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("doc:sync"), summary: docSummary, documents: catalog, presence,
    update: z.base64(), byteLength: z.number(),
  }),
  z.object({ type: z.literal("doc:yjs_update"), summary: docSummary, update: z.base64(), byteLength: z.number() }),
  z.object({ type: z.literal("doc:presence"), docId, presence }),
  z.object({ type: z.literal("doc:catalog"), documents: catalog }),
  z.object({
    type: z.literal("doc:ack"), requestId: peerId,
    edit: z.object({ docId, start: offset, end: offset, snippet: z.string() }).optional(),
  }),
  z.object({ type: z.literal("doc:error"), message: z.string(), requestId: peerId.optional() }),
]);
export type DocServerMessage = z.infer<typeof docServerMessage>;
