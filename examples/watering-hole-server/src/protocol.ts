import { z } from "zod";

export const APP_URI = "ui://watering-hole/mcp-app.html";
export const APP_NAME = "Namibia Watering Hole";
export const CHANNEL_ID = "watering-hole-cam";
export const CONTROL_LABEL = "mcp-control";
export const TIME_ZONE = "Africa/Windhoek";
export const TIME_ABBR = "CAT";

export const cameraIdSchema = z.enum(["namib-watering-hole", "etosha-elephants", "savanna-riverbank"]);
export type CameraId = z.infer<typeof cameraIdSchema>;
export const DEFAULT_CAMERA: CameraId = "namib-watering-hole";

export const cameras = {
  "namib-watering-hole": { name: "Namib Watering Hole", location: "Namibia" },
  "etosha-elephants": { name: "Etosha Elephants", location: "Namutoni, Etosha National Park" },
  "savanna-riverbank": { name: "Savanna Riverbank", location: "Satara, Kruger National Park, South Africa" },
} satisfies Record<CameraId, { name: string; location: string }>;

export const commands = { select: "wildlife:select_cam", log: "wildlife:log_sighting", bookmark: "wildlife:bookmark" } as const;
export const logEvent = "sighting:logged";
const actor = z.enum(["human", "model"]);
const note = z.string().trim().min(1).max(300);
export const clientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal(commands.select), actor, cameraId: cameraIdSchema }),
  z.object({ type: z.literal(commands.log), actor, species: note, note: note.optional() }),
  z.object({ type: z.literal(commands.bookmark), actor, note }),
]);
export type Command = z.infer<typeof clientMessageSchema>;

const weather = z.object({
  sampledAtLocal: z.string(),
  temperatureC: z.number(),
  humidityPercent: z.number(),
  condition: z.string(),
  weatherCode: z.number(),
  windKmh: z.number(),
  precipitationMm: z.number(),
  cloudCoverPercent: z.number(),
  isDay: z.boolean(),
  sunriseLocal: z.string(),
  sunsetLocal: z.string(),
});
export const sightingSchema = z.object({
  id: z.number(),
  species: z.string(),
  scientificName: z.string(),
  observedOn: z.string(),
  url: z.string(),
});
export const telemetrySchema = z.object({
  timestamp: z.number(),
  timeZone: z.literal(TIME_ZONE),
  localTime: z.string(),
  weather: weather.nullable(),
  lighting: z.enum(["Daylight", "Golden hour", "Night"]).nullable(),
  areaSightings: z.array(sightingSchema).nullable(),
  sightingsUpdatedAt: z.number().nullable(),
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
