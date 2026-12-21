import type { TLBinding, TLPageId, TLShape } from "@tldraw/tlschema";
import { z } from "zod";

export const SOURCE_ID = "tldraw-live-canvas";
export const RESOURCE_URI = "ui://tldraw/mcp-app.html";
export const PAGE_ID = "page:page" as TLPageId;
export const SAMPLE_PROMPT = "Add a violet sticky note labeled ‘Agent was here’ to the tldraw canvas.";

export const shapeId = z.string().regex(/^(?:shape:)?[\w-]{1,120}$/)
  .describe("Simple shape ID, or the same ID with its tldraw shape: prefix");
const coordinate = z.number().min(-1_000_000).max(1_000_000);
const size = z.number().min(1).max(100_000);
const point = z.object({ x: coordinate, y: coordinate });
const color = z.enum([
  "black", "grey", "white", "red", "light-red", "orange", "yellow", "green",
  "light-green", "blue", "light-blue", "violet", "light-violet",
]);
const kind = z.enum(["rectangle", "ellipse", "triangle", "diamond", "hexagon", "text", "note", "arrow"]);
const style = {
  text: z.string().max(4000).optional(),
  color: color.optional(),
  w: size.optional(),
  h: size.optional(),
};

export const action = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("create"), shapeId, _type: kind, ...point.shape, ...style,
    end: point.optional().describe("Arrow endpoint relative to its x and y"),
  }),
  z.strictObject({
    op: z.literal("update"), shapeId, ...point.partial().shape, ...style,
    end: point.optional().describe("Arrow endpoint relative to its x and y"),
  }),
  z.strictObject({ op: z.literal("delete"), shapeId }),
]);
export const actions = z.array(action).min(1).max(100);
export type Action = z.infer<typeof action>;

const recordId = z.string().regex(/^(shape|binding):[^\s]{1,150}$/);
const fields = z.record(z.string(), z.unknown());
const record = z.intersection(fields, z.object({
  id: recordId, typeName: z.enum(["shape", "binding"]), type: z.string(), props: fields,
}));
const edit = z.discriminatedUnion("op", [
  z.object({ op: z.literal("put"), record }),
  z.object({ op: z.literal("update"), id: recordId, fields, props: fields }),
  z.object({ op: z.literal("remove"), id: recordId }),
]);
const changeId = z.string().min(1).max(100);
const selection = z.array(recordId).max(1000);
const cursor = point.nullable().describe("Canvas page coordinates, or null to hide the cursor");
const agentActions = { actions, changeId: changeId.optional() };

// Host/agent actions lead the advertised schema. The editor uses the native
// record patch variant so freehand strokes, groups and arrow bindings keep fidelity.
export const clientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("tldraw:apply_ops"), ...agentActions }),
  z.object({ type: z.literal("tldraw:exec"), ...agentActions }),
  z.object({ type: z.literal("tldraw:cursor"), cursor }),
  z.object({ type: z.literal("tldraw:clear"), changeId: changeId.optional() }),
  z.object({ type: z.literal("tldraw:sync") }),
  z.object({ type: z.literal("tldraw:diff"), changeId, edits: z.array(edit).max(2000) }),
  z.object({ type: z.literal("tldraw:presence"), cursor, selectedIds: selection }),
]);
export type ClientMessage = z.infer<typeof clientMessage>;
export type RecordEdit = z.infer<typeof edit>;
export type CanvasRecord = TLShape | TLBinding;

const mediaShapes = new Set(["bookmark", "embed", "image", "video"]);
export function isDrawingShape(shape: TLShape): boolean {
  return !mediaShapes.has(shape.type);
}

const presence = z.object({
  actor: z.enum(["human", "agent"]),
  connectionId: z.string(),
  selectedIds: selection,
  cursor: z.object({ x: z.number(), y: z.number() }).nullable().describe("Cursor in canvas page coordinates"),
});
export type Presence = z.infer<typeof presence>;
const revision = z.number().int().nonnegative();

export const serverMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("tldraw:snapshot"), revision, records: z.array(record), presence: z.array(presence) }),
  z.object({
    type: z.literal("tldraw:patch"), revision, upserts: z.array(record), removes: z.array(recordId),
    actor: presence.shape.actor, connectionId: z.string().optional(), changeId: changeId.optional(),
  }),
  z.object({ type: z.literal("tldraw:presence"), ...presence.shape }),
  z.object({ type: z.literal("tldraw:error"), message: z.string(), changeId: changeId.optional() }),
]);

type Patch = {
  type: "tldraw:patch";
  revision: number;
  upserts: CanvasRecord[];
  removes: CanvasRecord["id"][];
  actor: Presence["actor"];
  connectionId?: string;
  changeId?: string;
};
export type CanvasEvent =
  | { type: "tldraw:snapshot"; revision: number; records: CanvasRecord[]; presence: Presence[] }
  | Patch
  | ({ type: "tldraw:presence" } & Presence)
  | { type: "tldraw:error"; message: string; changeId?: string };

export function editedId(change: RecordEdit): CanvasRecord["id"] {
  return (change.op === "put" ? change.record.id : change.id) as CanvasRecord["id"];
}

export function applyRecordEdit(current: CanvasRecord | undefined, edit: RecordEdit): CanvasRecord | undefined {
  switch (edit.op) {
    case "put": return edit.record as unknown as CanvasRecord;
    case "update":
      if (!current) return;
      return {
        ...current, ...edit.fields,
        id: current.id, type: current.type, typeName: current.typeName,
        props: { ...current.props, ...edit.props },
      } as CanvasRecord;
    case "remove": return;
  }
}
