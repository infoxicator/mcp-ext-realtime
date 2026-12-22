import { feedProtocol } from "@mcp-realtime/video-feed/protocol";
import { z } from "zod";

export const APP_URI = "ui://nasa-video/mcp-app.html";
export const SOURCE_ID = "nasa-live-video";
export const DEFAULT_FEED = "iss-earth-orbit";

export const feeds = {
  "iss-earth-orbit": { name: "ISS Earth Orbit", location: "low Earth orbit" },
  "nasa-artemis-moon": { name: "Artemis / Lunar", location: "the Moon" },
  "nasa-solar-dynamics": { name: "Solar Dynamics", location: "the Sun" },
  "custom-live": { name: "Custom Live Feed", location: "configured by the operator" },
};
export type FeedId = keyof typeof feeds;

export const issSchema = z.object({
  latitude: z.number(),
  longitude: z.number(),
  altitudeKm: z.number(),
  velocityKmh: z.number(),
  visibility: z.enum(["daylight", "eclipsed"]),
  countryCode: z.string().nullable(),
  timezoneId: z.string().nullable(),
  timestamp: z.number(),
});
export type IssPosition = z.infer<typeof issSchema>;

export const conditionsSchema = z.object({
  iss: issSchema.nullable(),
  crew: z.array(z.string()),
  crewSource: z.enum(["open-notify", "launch-library"]).nullable(),
});
export type Conditions = z.infer<typeof conditionsSchema>;

export const protocol = feedProtocol(
  ["iss-earth-orbit", "nasa-artemis-moon", "nasa-solar-dynamics", "custom-live"], ["flag", "bookmark"], conditionsSchema,
);
export const { clientMessageSchema, serverMessageSchema: sceneStateSchema } = protocol;
