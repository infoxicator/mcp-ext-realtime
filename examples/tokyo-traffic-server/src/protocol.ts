import { feedProtocol, weatherSchema } from "@mcp-realtime/video-feed/protocol";
import { z } from "zod";

export const APP_URI = "ui://tokyo-traffic/mcp-app.html";
export const APP_NAME = "Tokyo Traffic";
export const SOURCE_ID = "tokyo-traffic-cam";
export const TIME_ZONE = "Asia/Tokyo";
export const TIME_ABBR = "JST";

export const cameras = {
  "shibuya-crossing": { name: "Shibuya Crossing", location: "Shibuya, Tokyo" },
  "shinjuku-traffic": { name: "Shinjuku Traffic", location: "Kabukichō, Shinjuku, Tokyo" },
  "tokyo-expressway": { name: "Tokyo Expressway", location: "Rainbow Bridge, Tokyo Bay" },
};

export const conditionsSchema = z.object({
  weather: weatherSchema.nullable(),
  airQuality: z.object({ sampledAtLocal: z.string(), pm25: z.number().nullable(), usAqi: z.number().nullable() }).nullable(),
});
export type Conditions = z.infer<typeof conditionsSchema>;

export const protocol = feedProtocol(
  ["shibuya-crossing", "shinjuku-traffic", "tokyo-expressway"], ["incident", "bookmark"], conditionsSchema,
);
export const { clientMessageSchema, serverMessageSchema } = protocol;
