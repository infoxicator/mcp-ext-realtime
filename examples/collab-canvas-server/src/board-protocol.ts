import { z } from "zod";

export const SOURCE_ID = "collab-canvas";
export const RESOURCE_URI = "ui://collab-canvas/mcp-app.html";
export const STATE_URI = "collab-canvas://board/state";
export const SAMPLE_PROMPT = "Add a Redis cache and a Postgres database to the collaborative board and connect them to the API gateway.";
export const BOARD_WIDTH = 1120;
export const BOARD_HEIGHT = 620;
export const NODE_WIDTH = 192;
export const NODE_HEIGHT = 84;

export const nodeKinds = ["service", "db", "cache", "queue", "note"] as const;
export const nodeColors: Record<NodeKind, string> = {
  service: "#2568af",
  db: "#197659",
  cache: "#b34368",
  queue: "#7956aa",
  note: "#8c671a",
};

export const idSchema = z.string().regex(/^[\w-]{1,100}$/);
export const labelSchema = z.string().trim().min(1).max(100);
export const edgeLabelSchema = z.string().trim().max(40);
/** By which path an edit came. A hint for the badge and cursor, not proof of who acted. */
const authorSchema = z.enum(["human", "agent"]);
const pointSchema = z.object({ x: z.number(), y: z.number() });
const shapeSchema = pointSchema.extend({
  id: idSchema,
  kind: z.enum(nodeKinds),
  label: labelSchema,
  width: z.number(),
  height: z.number(),
  color: z.string(),
  author: authorSchema,
});
const edgeSchema = z.object({
  id: idSchema,
  from: idSchema,
  to: idSchema,
  label: edgeLabelSchema.optional(),
});

/** Input from the user's view. The model acts with tools. */
export const boardInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("board:sync") }),
  z.object({ type: z.literal("board:reset") }),
  pointSchema.extend({ type: z.literal("shape:add"), id: idSchema, kind: z.enum(nodeKinds), label: labelSchema }),
  z.object({ type: z.literal("shape:rename"), id: idSchema, label: labelSchema }),
  pointSchema.extend({ type: z.literal("shape:move"), id: idSchema, changeId: idSchema.optional() }),
  z.object({ type: z.literal("shape:delete"), id: idSchema }),
  z.object({ type: z.literal("edge:add"), id: idSchema, from: idSchema, to: idSchema }),
  z.object({ type: z.literal("selection:set"), id: idSchema.nullable() }),
  pointSchema.extend({ type: z.literal("cursor:move") }),
  z.object({ type: z.literal("agent:toggle"), enabled: z.boolean() }),
]);

export const boardEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("board:snapshot"),
    nodes: z.array(shapeSchema),
    edges: z.array(edgeSchema),
    cursors: z.object({
      human: pointSchema.nullable(),
      agent: pointSchema.nullable(),
    }),
  }),
  z.object({
    type: z.literal("collab:metrics"),
    agentEnabled: z.boolean(),
    agentStatus: z.string(),
    humanEdits: z.number(),
    agentEdits: z.number(),
  }),
  z.object({ type: z.literal("shape:upsert"), shape: shapeSchema, actor: authorSchema }),
  pointSchema.extend({
    type: z.literal("shape:move"),
    id: idSchema,
    actor: authorSchema,
    changeId: idSchema.optional(),
  }),
  z.object({ type: z.literal("shape:delete"), id: idSchema, actor: authorSchema }),
  z.object({ type: z.literal("edge:upsert"), edge: edgeSchema, actor: authorSchema }),
  pointSchema.extend({ type: z.literal("cursor:move"), actor: authorSchema }),
  /** Only to the sender: its input did not take effect. */
  z.object({ type: z.literal("board:error"), message: z.string() }),
]);

export type BoardInput = z.input<typeof boardInputSchema>;
export type Point = z.infer<typeof pointSchema>;
export type Edge = z.infer<typeof edgeSchema>;
export type NodeKind = (typeof nodeKinds)[number];
export type Author = z.infer<typeof authorSchema>;
export type Shape = z.infer<typeof shapeSchema>;
export type Cursors = Record<Author, Point | null>;

export type BoardSnapshot = Extract<z.infer<typeof boardEventSchema>, { type: "board:snapshot" }>;
export type CollabMetrics = Extract<z.infer<typeof boardEventSchema>, { type: "collab:metrics" }>;
export type BoardEvent = z.infer<typeof boardEventSchema>;

export const GRID_SLOTS: readonly Point[] = Array.from({ length: 24 }, (_, index) => ({
  x: 44 + (index % 4) * 266,
  y: 16 + Math.floor(index / 4) * 100,
}));

export function createShape(id: string, kind: NodeKind, label: string, point: Point, author: Author): Shape {
  return {
    id,
    kind,
    label,
    ...point,
    author,
    width: kind === "note" ? 224 : NODE_WIDTH,
    height: NODE_HEIGHT,
    color: nodeColors[kind],
  };
}

export function clampPosition(point: Point, width = 0, height = 0): Point {
  return {
    x: Math.round(Math.max(0, Math.min(BOARD_WIDTH - width, point.x))),
    y: Math.round(Math.max(0, Math.min(BOARD_HEIGHT - height, point.y))),
  };
}

export function openPosition(nodes: readonly Shape[], width: number, height: number, near: Point): Point | undefined {
  const slots = [...GRID_SLOTS].sort(
    (a, b) => Math.hypot(a.x - near.x, a.y - near.y) - Math.hypot(b.x - near.x, b.y - near.y),
  );
  return slots.find((slot) =>
    nodes.every(
      (node) =>
        slot.x + width + 12 <= node.x ||
        node.x + node.width + 12 <= slot.x ||
        slot.y + height + 12 <= node.y ||
        node.y + node.height + 12 <= slot.y,
    ),
  );
}
