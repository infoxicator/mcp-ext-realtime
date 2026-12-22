import { cached, describeWeather, fetchJson, localTime, openMeteo } from "@mcp-realtime/video-feed/server";
import { z } from "zod";
import { TIME_ABBR, TIME_ZONE, type Conditions } from "./protocol.js";

const place = { latitude: "-19.1778", longitude: "15.9182", timezone: TIME_ZONE };
const getWeather = openMeteo(place);

const sightingsSchema = z.object({
  results: z.array(z.object({
    id: z.number(),
    observed_on: z.string().nullable(),
    taxon: z.object({ id: z.number(), name: z.string(), preferred_common_name: z.string().optional() }).nullable(),
  })),
});
const getSightings = cached(async () => {
  const url = new URL("https://api.inaturalist.org/v1/observations");
  url.search = new URLSearchParams({
    lat: place.latitude, lng: place.longitude, radius: "120",
    iconic_taxa: "Mammalia,Aves", per_page: "8", order_by: "observed_on", order: "desc", quality_grade: "research",
  }).toString();
  const { results } = await fetchJson(url, sightingsSchema);
  const seen = new Set<number>();
  return results.flatMap(({ id, observed_on, taxon }) => {
    if (!taxon || !observed_on || seen.has(taxon.id)) return [];
    seen.add(taxon.id);
    return [{
      id, species: taxon.preferred_common_name ?? taxon.name, scientificName: taxon.name,
      observedOn: observed_on, url: `https://www.inaturalist.org/observations/${id}`,
    }];
  });
}, 15 * 60_000, 5 * 60_000);

function getLighting(weather: Conditions["weather"]): Conditions["lighting"] {
  const time = localTime(TIME_ZONE).replace(" ", "T");
  if (weather?.sunriseLocal.slice(0, 10) !== time.slice(0, 10)) return null;
  // All three times are in the same local time zone.
  const comparable = (local: string) => Date.parse(`${local}Z`);
  const now = comparable(time);
  const dawn = comparable(weather.sunriseLocal);
  const dusk = comparable(weather.sunsetLocal);
  const hour = 3600_000;
  if (now < dawn || now >= dusk) return "Night";
  if (now < dawn + hour || now >= dusk - hour) return "Golden hour";
  return "Daylight";
}

export async function getConditions(): Promise<Conditions> {
  const [weather, sightings] = await Promise.all([getWeather(), getSightings()]);
  return { weather: weather ?? null, lighting: getLighting(weather ?? null), areaSightings: sightings ?? null };
}

export function describeConditions({ weather, lighting, areaSightings }: Conditions, detail: "brief" | "full") {
  const now = `Etosha: ${describeWeather(weather)}${lighting ? `, ${lighting.toLowerCase()}` : ""}.`;
  if (detail === "brief") return now;
  const species = areaSightings?.map(({ species, observedOn }) => `${species} (${observedOn})`).join(", ");
  return `${localTime(TIME_ZONE)} ${TIME_ABBR}. ${now}${species ? `\nReported to iNaturalist within 120 km, not seen on camera: ${species}.` : ""}`;
}
