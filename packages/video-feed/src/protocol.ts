import { z } from "zod";

export const creditSchema = z.object({
  creator: z.string(), license: z.string(), licenseUrl: z.string(), page: z.string(),
});
export type Credit = z.infer<typeof creditSchema>;

export const footageSchema = z.enum(["loading", "live", "recording", "archive", "test-pattern", "unavailable"]);
export type Footage = z.infer<typeof footageSchema>;

export const weatherSchema = z.object({
  sampledAtLocal: z.string(),
  temperatureC: z.number(),
  feelsLikeC: z.number(),
  humidityPercent: z.number(),
  condition: z.string(),
  windKmh: z.number(),
  precipitationMm: z.number(),
  visibilityM: z.number().nullable(),
  cloudCoverPercent: z.number(),
  sunriseLocal: z.string(),
  sunsetLocal: z.string(),
});
export type Weather = z.infer<typeof weatherSchema>;

export const noteTextSchema = z.string().trim().min(1).max(300);

/** The messages between a feed server and its view. */
export function feedProtocol<Id extends string, Kind extends string, Conditions extends z.ZodType>(
  cameraIds: readonly [Id, ...Id[]], noteKinds: readonly [Kind, ...Kind[]], conditionsSchema: Conditions,
) {
  const cameraIdSchema = z.enum(cameraIds);
  const kindSchema = z.enum(noteKinds);
  const noteSchema = z.object({
    id: z.string(),
    /** Which path it came through, as a hint. An App can also call tools. */
    by: z.enum(["human", "model"]),
    kind: kindSchema,
    cameraId: cameraIdSchema,
    text: z.string(),
    detail: z.string().nullable(),
    timestamp: z.number(),
  });
  return {
    cameraIdSchema,
    kindSchema,
    conditionsSchema,
    /** Input from the user's side. The model acts through tools. */
    clientMessageSchema: z.discriminatedUnion("type", [
      z.object({ type: z.literal("feed:select_camera"), cameraId: cameraIdSchema }),
      z.object({ type: z.literal("feed:note"), kind: kindSchema, text: noteTextSchema }),
    ]),
    serverMessageSchema: z.object({
      type: z.literal("feed:state"),
      cameraId: cameraIdSchema,
      cameraName: z.string(),
      location: z.string(),
      footage: footageSchema,
      videoTitle: z.string().nullable(),
      credit: creditSchema.nullable(),
      conditions: conditionsSchema.nullable(),
      notes: z.array(noteSchema),
    }),
  };
}

export type FeedProtocol<Conditions = unknown> = ReturnType<typeof feedProtocol<string, string, z.ZodType<Conditions>>>;
export type FeedState<Conditions = unknown> = z.infer<FeedProtocol<Conditions>["serverMessageSchema"]>;
export type Note = FeedState["notes"][number];
export type FeedCommand = z.infer<FeedProtocol["clientMessageSchema"]>;

/** In the `_meta` of the tool result that opens a feed, for a view whose host has no `realtime`. */
export const DIRECT_VIEW_KEY = "mcp-realtime-demo/direct-view";
export interface DirectView {
  /** GET streams messages: a type byte, a 32-bit length, and the payload. POST takes the user's input. */
  url: string;
  /** Call it again for a new URL when this one is gone, such as after a restart. */
  tool: string;
}
export const DIRECT_MESSAGE = { state: 1, picture: 2 } as const;
