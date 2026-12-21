import { z } from "zod";

export const SOURCE_ID = "browser-kvm";
export const CONTROL_LABEL = "mcp-control";
export const APP_URI = "ui://browser-kvm/mcp-app.html";
export const PLAYGROUND_PATH = "/playground";
export const VIEWPORT = { width: 960, height: 600 };
export const FPS = 12;

const actorSchema = z.enum(["human", "agent"]);
export const controllerSchema = z.enum(["human", "agent", "shared"]);
export const browserUrlSchema = z.url({ protocol: /^https?$/ }).max(2048);
const base = { actor: actorSchema.default("human"), id: z.string().min(1).max(64).optional() };
const point = {
  x: z.number().min(0).max(VIEWPORT.width),
  y: z.number().min(0).max(VIEWPORT.height),
  space: z.enum(["normalized", "viewport"]).optional().describe("Defaults to normalized when both coordinates are at most 1, otherwise CSS viewport pixels."),
};
const target = z.string().min(1).max(180).optional()
  .describe("Visible name of the control, such as \"Name\" or \"Reserve room\". Preferred over coordinates.");
const optionalPoint = { x: point.x.optional(), y: point.y.optional(), space: point.space, target };
const key = z.string().min(1).max(32);
const delta = z.number().min(-4000).max(4000);

export const clientMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...base, type: z.literal("browser:navigate"), url: browserUrlSchema }),
  z.strictObject({
    ...base, ...optionalPoint, type: z.literal("browser:click"),
    button: z.enum(["left", "middle", "right"]).default("left"),
    count: z.number().int().min(1).max(2).default(1),
  }),
  z.strictObject({ ...base, ...point, type: z.literal("browser:move") }),
  z.strictObject({
    ...base, ...optionalPoint, type: z.literal("browser:type"),
    text: z.string().max(4096).describe("Goes into the target field, or into the focused field when no target or point is given."),
    submit: z.boolean().default(false).describe("Press Enter afterwards."),
  }),
  z.strictObject({
    ...base, type: z.literal("browser:key"), key, code: key.optional(),
    modifiers: z.number().int().min(0).max(15).default(0).describe("Alt=1, Ctrl=2, Meta=4, Shift=8."),
  }),
  z.strictObject({ ...base, type: z.literal("browser:scroll"), deltaX: delta.default(0), deltaY: delta, x: point.x.optional(), y: point.y.optional(), space: point.space }),
  z.strictObject({ ...base, type: z.literal("browser:back") }),
  z.strictObject({ ...base, type: z.literal("browser:forward") }),
  z.strictObject({ ...base, type: z.literal("browser:reload") }),
  z.strictObject({ ...base, type: z.literal("browser:set_control"), controller: controllerSchema }),
]);

export type Command = z.output<typeof clientMessageSchema>;
export type CommandInput = z.input<typeof clientMessageSchema>;
export type Actor = z.infer<typeof actorSchema>;
export type Controller = z.infer<typeof controllerSchema>;

const cursorSchema = z.object({ x: z.number(), y: z.number(), timestamp: z.number() });
const lastInputSchema = z.object({ type: z.string(), actor: actorSchema, timestamp: z.number() });
export const stateSchema = z.object({
  type: z.literal("browser:state"),
  connectionId: z.string(),
  url: z.string(),
  title: z.string(),
  viewport: z.object({ width: z.number(), height: z.number() }),
  controller: controllerSchema,
  lastInput: lastInputSchema.nullable(),
  engine: z.enum(["starting", "chromium", "fallback", "unavailable"]),
  fps: z.number(),
  humanCursor: cursorSchema.nullable(),
  agentCursor: cursorSchema.nullable(),
  humanClick: cursorSchema.nullable(),
  agentClick: cursorSchema.nullable(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  error: z.string().optional(),
});

export const receiptSchema = z.object({
  type: z.literal("browser:action_receipt"),
  id: z.string().optional(),
  action: z.string(),
  actor: actorSchema,
  ok: z.boolean(),
  error: z.string().optional(),
  control: z.object({ role: z.string(), name: z.string() }).optional().describe("The control that received a click or text."),
  timestamp: z.number(),
});

export const serverMessageSchema = z.discriminatedUnion("type", [stateSchema, receiptSchema]);
export type BrowserState = z.infer<typeof stateSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
export type Cursor = z.infer<typeof cursorSchema>;

export function viewportPoint({ x, y, space }: { x: number; y: number; space?: "normalized" | "viewport" }) {
  const relative = space === "normalized" || (space === undefined && x <= 1 && y <= 1);
  if (relative && (x > 1 || y > 1)) throw new Error("Normalized coordinates must be between 0 and 1.");
  return {
    x: Math.min(VIEWPORT.width - 1, relative ? x * VIEWPORT.width : x),
    y: Math.min(VIEWPORT.height - 1, relative ? y * VIEWPORT.height : y),
  };
}

export function requirePoint({ x, y, space }: { x?: number; y?: number; space?: "normalized" | "viewport" }) {
  if (x === undefined || y === undefined) throw new Error("Provide a target name, or both x and y.");
  return { x, y, space };
}
