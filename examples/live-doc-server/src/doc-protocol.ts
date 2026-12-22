import { z } from "zod";

export const SOURCE_ID = "live-crdt-doc";
export const RESOURCE_URI = "ui://live-doc/mcp-app.html";
/** The live state of all documents, as text. */
export const STATE_URI = "live-doc://documents/state";
export const DEFAULT_DOC_ID = "mcp-realtime-sep.md";

export const docId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/)
  .describe("Document file name, e.g. mcp-realtime-sep.md");
const offset = z.number().int().nonnegative().describe("Zero-based UTF-16 offset");
const text = z.string().max(100_000).describe("New text, including an empty string to delete");
const peerId = z.string().min(1).max(128);
const encodedPosition = z.base64().min(4).max(512);
const encodedUpdate = z.base64().min(4).max(2_000_000);

const operation = <T extends string>(name: T) => ({ operation: z.literal(name), docId, text });
export const editInput = z.discriminatedUnion("operation", [
  z.object({
    ...operation("replace_selection"),
    expectedText: z.string().min(1).describe("The exact text you saw selected. Refused if nobody has it selected now."),
    connectionId: peerId.optional().describe("Whose selection, when several people have the same text selected"),
  }),
  z.object({
    ...operation("replace_match"),
    match: z.string().min(1).max(100_000).describe("Exact text to replace. It must occur once in the document."),
  }),
  z.object({
    ...operation("insert"), offset,
    revision: z.number().int().nonnegative().describe("The document revision you last saw. Refused if the document changed after it."),
  }),
  z.object({
    ...operation("replace_range"), start: offset, end: offset,
    expectedText: z.string().describe("The exact text you saw in the range. Refused if it is different now."),
  }),
]);
export type DocEdit = z.infer<typeof editInput>;

/** What the editor sends. A model edits with tools, so its edits have a result. */
export const docClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("doc:sync_request"), stateVector: encodedUpdate.optional(), docId: docId.optional() }),
  z.object({ type: z.literal("doc:yjs_update"), docId, update: encodedUpdate }),
  z.object({ type: z.literal("doc:switch_doc"), docId, create: z.boolean().optional() }),
  z.object({
    type: z.literal("doc:cursor"), docId, anchor: offset, head: offset,
    relativeAnchor: encodedPosition.optional(), relativeHead: encodedPosition.optional(),
  }),
]);
export type DocClientMessage = z.infer<typeof docClientMessage>;

export const docSummary = z.object({
  docId, revision: z.number(), language: z.enum(["markdown", "typescript", "text"]), lineCount: z.number(), characterCount: z.number(),
});
export type DocSummary = z.infer<typeof docSummary>;

export const docPresence = z.object({
  connectionId: peerId, agent: z.boolean().describe("Placed by a tool's edit"), name: z.string(), color: z.string(), docId,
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
  z.object({ type: z.literal("doc:error"), message: z.string() }),
]);
export type DocServerMessage = z.infer<typeof docServerMessage>;
