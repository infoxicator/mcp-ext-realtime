import { cached, fetchJson } from "@mcp-realtime/video-feed/server";
import { z } from "zod";
import type { Conditions, IssPosition } from "./protocol.js";

const ISS_API = "https://api.wheretheiss.at/v1";
const ISS_STATION = "https://ll.thespacedevs.com/2.3.0/space_stations/4/";
const OPEN_NOTIFY = "http://api.open-notify.org/astros.json";

const positionSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  altitude: z.number(),
  velocity: z.number(),
  visibility: z.enum(["daylight", "eclipsed"]),
  timestamp: z.number(),
  units: z.literal("kilometers"),
});
const regionSchema = z.object({
  country_code: z.string().nullish(),
  timezone_id: z.string().nullish(),
});
const openNotifySchema = z.object({
  people: z.array(z.object({ name: z.string(), craft: z.string() })),
});
const expeditionsSchema = z.object({
  active_expeditions: z.array(z.object({ id: z.number() })),
});
const expeditionCrewSchema = z.object({
  crew: z.array(z.object({ astronaut: z.object({ name: z.string(), in_space: z.boolean() }) })),
});

const getPosition = cached(async (): Promise<IssPosition> => {
  const position = await fetchJson(`${ISS_API}/satellites/25544`, positionSchema);
  const coordinate = [position.latitude, position.longitude].map((value) => value.toFixed(5)).join(",");
  const region = await fetchJson(`${ISS_API}/coordinates/${coordinate}`, regionSchema).catch(() => null);
  return {
    latitude: position.latitude,
    longitude: position.longitude,
    altitudeKm: position.altitude,
    velocityKmh: position.velocity,
    visibility: position.visibility,
    countryCode: region?.country_code?.match(/^[A-Z]{2}$/)?.[0] ?? null,
    timezoneId: region?.timezone_id || null,
    timestamp: position.timestamp * 1000,
  };
}, 1800, 2000);

async function expeditionCrew() {
  const { active_expeditions } = await fetchJson(ISS_STATION, expeditionsSchema);
  const expeditions = await Promise.all(active_expeditions.map(({ id }) =>
    fetchJson(`https://ll.thespacedevs.com/2.3.0/expeditions/${id}/`, expeditionCrewSchema),
  ));
  return [...new Set(expeditions.flatMap(({ crew }) =>
    crew.filter(({ astronaut }) => astronaut.in_space).map(({ astronaut }) => astronaut.name),
  ))];
}

const getCrew = cached(async (): Promise<Omit<Conditions, "iss">> => {
  // Open Notify can return a successful but outdated manifest. Prefer the active ISS expedition.
  const [active, openNotify] = await Promise.all([
    expeditionCrew().catch(() => []),
    fetchJson(OPEN_NOTIFY, openNotifySchema).catch(() => undefined),
  ]);
  if (active.length) return { crew: active, crewSource: "launch-library" };
  if (!openNotify) throw new Error("ISS crew sources unavailable");
  return {
    crew: openNotify.people.filter(({ craft }) => craft === "ISS").map(({ name }) => name),
    crewSource: "open-notify",
  };
}, 30 * 60_000, 60_000);

export async function getConditions(): Promise<Conditions> {
  const [position, crew] = await Promise.all([getPosition(), getCrew()]);
  return { iss: position ?? null, ...(crew ?? { crew: [], crewSource: null }) };
}

export const describePosition = ({ latitude, longitude }: IssPosition) =>
  `ISS at ${latitude.toFixed(2)}°, ${longitude.toFixed(2)}°`;

/**
 * The station moves 7 km every second. The brief version rounds its position to 15 degrees, which it
 * crosses in about four minutes, so that observations do not repeat a number the model cannot use.
 */
export function describeConditions({ iss, crew, crewSource }: Conditions, detail: "brief" | "full") {
  if (!iss) return "ISS position unavailable.";
  const region = iss.countryCode ? `over ${iss.countryCode}` : "over the ocean or an unnamed region";
  const light = iss.visibility === "daylight" ? "in daylight" : "in the Earth's shadow";
  if (detail === "brief") {
    const near = (value: number, positive: string, negative: string) => {
      const rounded = Math.round(value / 15) * 15;
      return `${Math.abs(rounded)}°${rounded < 0 ? negative : positive}`;
    };
    return `the ISS is near ${near(iss.latitude, "N", "S")} ${near(iss.longitude, "E", "W")}, ${region}, ${light}.`;
  }
  return [
    `${describePosition(iss)}, ${region}, ${light}, ${iss.altitudeKm.toFixed(1)} km up at ${Math.round(iss.velocityKmh)} km/h. Sampled ${new Date(iss.timestamp).toISOString()}.`,
    crew.length
      ? `Crew (${crewSource === "launch-library" ? "active expedition" : "Open Notify, may be out of date"}): ${crew.join(", ")}.`
      : "Crew list unavailable.",
  ].join("\n");
}
