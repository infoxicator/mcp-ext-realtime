import { z } from "zod";

export const APP_URI = "ui://nasa-video/mcp-app.html";
export const CHANNEL_ID = "nasa-live-video";
export const DEFAULT_FEED = "iss-earth-orbit";
export const CONTROL_LABEL = "mcp-control";

export const feedIdSchema = z.enum([
  "iss-earth-orbit", "nasa-artemis-moon", "nasa-solar-dynamics", "custom-live",
]);
export type FeedId = z.infer<typeof feedIdSchema>;

export const feedTitles: Record<FeedId, string> = {
  "iss-earth-orbit": "ISS Earth Orbit",
  "nasa-artemis-moon": "Artemis / Lunar",
  "nasa-solar-dynamics": "Solar Dynamics",
  "custom-live": "Custom Live Feed",
};

export const sourceSchema = z.enum(["nasa-live-hls", "nasa-cdn-video", "fallback"]);
const actorSchema = z.enum(["human", "model"]);

export const clientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("nasa:select_feed"), feedId: feedIdSchema, actor: actorSchema }),
  z.object({ type: z.literal("nasa:bookmark"), note: z.string().trim().min(1).max(300), actor: actorSchema }),
  z.object({ type: z.literal("camera:flag"), reason: z.string().trim().min(1).max(300), actor: actorSchema }),
  z.object({ type: z.literal("nasa:refresh_telemetry"), actor: actorSchema }),
]);

export type NasaCommand = z.infer<typeof clientMessageSchema>;

export const issSchema = z.object({
  latitude: z.number(),
  longitude: z.number(),
  altitudeKm: z.number(),
  velocityKmh: z.number(),
  footprintKm: z.number(),
  visibility: z.enum(["daylight", "eclipsed"]),
  countryCode: z.string().nullable(),
  timezoneId: z.string().nullable(),
  timestamp: z.number(),
});
export type IssPosition = z.infer<typeof issSchema>;

const actionSchema = z.object({ label: z.string(), timestamp: z.number() });
const bookmarkSchema = z.object({
  id: z.string(),
  actor: actorSchema,
  note: z.string(),
  timestamp: z.number(),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
});

export const sceneStateSchema = z.object({
  type: z.literal("scene:state"),
  cameraId: feedIdSchema,
  cameraName: z.string(),
  source: sourceSchema,
  videoTitle: z.string(),
  nasaAssetId: z.string().nullable(),
  iss: issSchema.nullable(),
  crew: z.array(z.string()),
  crewSource: z.enum(["open-notify", "launch-library"]).nullable(),
  bookmarks: z.array(bookmarkSchema),
  anomaly: z.string().nullable(),
  objects: z.array(z.string()),
  lastActions: z.object({ human: actionSchema.optional(), model: actionSchema.optional() }),
  timestamp: z.number(),
});
export type SceneState = z.infer<typeof sceneStateSchema>;
