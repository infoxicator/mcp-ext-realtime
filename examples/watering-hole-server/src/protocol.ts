import { feedProtocol, weatherSchema } from "@mcp-realtime/video-feed/protocol";
import { z } from "zod";

export const APP_URI = "ui://watering-hole/mcp-app.html";
export const APP_NAME = "Namibia Watering Hole";
export const SOURCE_ID = "watering-hole-cam";
export const TIME_ZONE = "Africa/Windhoek";
export const TIME_ABBR = "CAT";

export const cameras = {
  "namib-watering-hole": { name: "Namib Watering Hole", location: "Namibia" },
  "etosha-elephants": { name: "Etosha Elephants", location: "Namutoni, Etosha National Park" },
  "savanna-riverbank": { name: "Savanna Riverbank", location: "Satara, Kruger National Park, South Africa" },
};

export const conditionsSchema = z.object({
  weather: weatherSchema.nullable(),
  lighting: z.enum(["Daylight", "Golden hour", "Night"]).nullable(),
  areaSightings: z.array(z.object({
    id: z.number(), species: z.string(), scientificName: z.string(), observedOn: z.string(), url: z.string(),
  })).nullable(),
});
export type Conditions = z.infer<typeof conditionsSchema>;

export const protocol = feedProtocol(
  ["namib-watering-hole", "etosha-elephants", "savanna-riverbank"], ["sighting", "bookmark"], conditionsSchema,
);
export const { clientMessageSchema, serverMessageSchema } = protocol;
