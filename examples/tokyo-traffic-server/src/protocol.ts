import { z } from "zod";

export const APP_URI = "ui://tokyo-traffic/mcp-app.html";
export const APP_NAME = "Tokyo Traffic";
export const CHANNEL_ID = "tokyo-traffic-cam";
export const CONTROL_LABEL = "mcp-control";
export const TIME_ZONE = "Asia/Tokyo";
export const TIME_ABBR = "JST";

export const cameraIdSchema = z.enum(["shibuya-crossing", "shinjuku-traffic", "tokyo-expressway"]);
export type CameraId = z.infer<typeof cameraIdSchema>;
export const DEFAULT_CAMERA: CameraId = "shibuya-crossing";

export const cameras = {
  "shibuya-crossing": { name: "Shibuya Crossing", location: "Shibuya, Tokyo" },
  "shinjuku-traffic": { name: "Shinjuku Traffic", location: "Kabukichō, Shinjuku, Tokyo" },
  "tokyo-expressway": { name: "Tokyo Expressway", location: "Rainbow Bridge, Tokyo Bay" },
} satisfies Record<CameraId, { name: string; location: string }>;

export const commands = { select: "traffic:select_cam", log: "traffic:flag_incident", bookmark: "traffic:bookmark" } as const;
export const logEvent = "incident:logged";
const actor = z.enum(["human", "model"]);
const note = z.string().trim().min(1).max(300);
export const clientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal(commands.select), actor, cameraId: cameraIdSchema }),
  z.object({ type: z.literal(commands.log), actor, reason: note }),
  z.object({ type: z.literal(commands.bookmark), actor, note }),
]);
export type Command = z.infer<typeof clientMessageSchema>;

const weather = z.object({
  sampledAtLocal: z.string(),
  temperatureC: z.number(),
  feelsLikeC: z.number(),
  condition: z.string(),
  weatherCode: z.number(),
  windKmh: z.number(),
  precipitationMm: z.number(),
  visibilityM: z.number().nullable(),
  cloudCoverPercent: z.number(),
  isDay: z.boolean(),
  sunriseLocal: z.string(),
  sunsetLocal: z.string(),
});
export const telemetrySchema = z.object({
  timestamp: z.number(),
  timeZone: z.literal(TIME_ZONE),
  localTime: z.string(),
  weather: weather.nullable(),
  airQuality: z.object({ sampledAtLocal: z.string(), pm25: z.number().nullable(), usAqi: z.number().nullable() }).nullable(),
});
export type Telemetry = z.infer<typeof telemetrySchema>;

export const creditSchema = z.object({
  creator: z.string(),
  license: z.string(),
  licenseUrl: z.string(),
  page: z.string(),
});
export type Credit = z.infer<typeof creditSchema>;

export const activitySchema = z.object({
  id: z.string(),
  actor,
  cameraId: cameraIdSchema,
  note: z.string().max(603),
  timestamp: z.number(),
});
export type Activity = z.infer<typeof activitySchema>;

export const sceneStateSchema = z.object({
  type: z.literal("scene:state"),
  cameraId: cameraIdSchema,
  cameraName: z.string(),
  location: z.string(),
  source: z.enum(["loading", "configured-live", "configured-recording", "youtube-live", "archive", "fallback", "unavailable"]),
  videoTitle: z.string().nullable(),
  credit: creditSchema.nullable(),
  telemetry: telemetrySchema.nullable(),
  activity: z.array(z.object({ type: z.enum([logEvent, "bookmark:added"]), entry: activitySchema })),
  timestamp: z.number(),
});
export type SceneState = z.infer<typeof sceneStateSchema>;

export const serverMessageSchema = z.discriminatedUnion("type", [
  sceneStateSchema,
  z.object({ type: z.literal("telemetry:update"), telemetry: telemetrySchema }),
  z.object({ type: z.literal(logEvent), entry: activitySchema }),
  z.object({ type: z.literal("bookmark:added"), entry: activitySchema }),
]);
