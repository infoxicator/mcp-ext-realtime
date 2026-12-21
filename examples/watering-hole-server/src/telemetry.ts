import { z } from "zod";
import { TIME_ZONE, type Telemetry } from "./protocol.js";

const localClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: TIME_ZONE, dateStyle: "short", timeStyle: "medium",
});

function localTime(timestamp: number) {
  return localClock.format(timestamp).replace(" ", "T");
}

const sunTimes = z.object({
  sunrise: z.tuple([z.string()]),
  sunset: z.tuple([z.string()]),
});

const conditions: Record<number, string> = {
  0: "Clear", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
  45: "Fog", 48: "Rime fog",
  51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle",
  61: "Light rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain",
  71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains",
  80: "Light showers", 81: "Showers", 82: "Heavy showers", 85: "Snow showers", 86: "Heavy snow showers",
  95: "Thunderstorms", 96: "Thunderstorms with hail", 99: "Thunderstorms with heavy hail",
};

class UpstreamError extends Error {
  constructor(readonly retryAfterMs: number) {
    super("Telemetry request failed");
  }
}

async function fetchJson<S extends z.ZodType>(url: URL, schema: S): Promise<z.output<S>> {
  const response = await fetch(url, { signal: AbortSignal.timeout(4500) });
  if (!response.ok) {
    const header = response.headers.get("retry-after");
    const retryAfter = header && /^\d+$/.test(header)
      ? Number(header) * 1000
      : header ? Date.parse(header) - Date.now() : 0;
    throw new UpstreamError(Number.isFinite(retryAfter) ? retryAfter : 0);
  }
  return schema.parse(await response.json());
}

// Share in-flight requests across all MCP tools and sessions. Retain the last
// sample on failure, with the original sample time, and back off before retrying.
function cached<T>(load: () => Promise<T>, ttl: number, retryDelay: number) {
  let value: T | null = null;
  let nextRequestAt = 0;
  let pending: Promise<T | null> | undefined;
  return () => {
    if (pending) return pending;
    if (Date.now() < nextRequestAt) return Promise.resolve(value);
    pending = load().then((result) => {
      value = result;
      nextRequestAt = Date.now() + ttl;
      return value;
    }, (error: unknown) => {
      nextRequestAt = Date.now() + Math.max(retryDelay, error instanceof UpstreamError ? error.retryAfterMs : 0);
      return value;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

function openMeteoUrl(endpoint: string, fields: Record<string, string>) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams({ ...coordinates, timezone: TIME_ZONE, ...fields }).toString();
  return url;
}

const coordinates = { latitude: "-19.1778", longitude: "15.9182" };
const weatherFields = z.object({
  temperature_2m: z.number(),
  relative_humidity_2m: z.number(),
  weather_code: z.number(),
  wind_speed_10m: z.number(),
  precipitation: z.number(),
  cloud_cover: z.number(),
  is_day: z.number(),
});

const getWeather = cached(async () => {
  const url = openMeteoUrl("https://api.open-meteo.com/v1/forecast", {
    current: Object.keys(weatherFields.shape).join(","),
    daily: "sunrise,sunset", forecast_days: "1",
  });
  const { current, daily } = await fetchJson(url, z.object({
    current: weatherFields.extend({ time: z.string() }), daily: sunTimes,
  }));
  return {
    sampledAtLocal: current.time,
    temperatureC: current.temperature_2m,
    humidityPercent: current.relative_humidity_2m,
    condition: conditions[current.weather_code] ?? "Unknown",
    weatherCode: current.weather_code,
    windKmh: current.wind_speed_10m,
    precipitationMm: current.precipitation,
    cloudCoverPercent: current.cloud_cover,
    isDay: current.is_day === 1,
    sunriseLocal: daily.sunrise[0],
    sunsetLocal: daily.sunset[0],
  };
}, 60_000, 30_000);

const observationSchema = z.object({
  id: z.number(),
  observed_on: z.string().nullable(),
  taxon: z.object({ id: z.number(), name: z.string(), preferred_common_name: z.string().optional() }).nullable(),
});

const getSightings = cached(async () => {
  const url = new URL("https://api.inaturalist.org/v1/observations");
  url.search = new URLSearchParams({
    lat: coordinates.latitude, lng: coordinates.longitude, radius: "120",
    iconic_taxa: "Mammalia,Aves", per_page: "8", order_by: "observed_on", order: "desc", quality_grade: "research",
  }).toString();
  const { results } = await fetchJson(url, z.object({ results: z.array(observationSchema) }));
  const seen = new Set<number>();
  const entries = results.flatMap(({ id, observed_on, taxon }) => {
    if (!taxon || !observed_on || seen.has(taxon.id)) return [];
    seen.add(taxon.id);
    return [{
      id, species: taxon.preferred_common_name ?? taxon.name, scientificName: taxon.name,
      observedOn: observed_on, url: `https://www.inaturalist.org/observations/${id}`,
    }];
  });
  return { entries, updatedAt: Date.now() };
}, 15 * 60_000, 5 * 60_000);

function getLighting(time: string, weather: Telemetry["weather"]): Telemetry["lighting"] {
  if (weather?.sunriseLocal.slice(0, 10) !== time.slice(0, 10)) return null;

  // All three time values are in the same local time zone.
  const comparable = (local: string) => Date.parse(local + "Z");
  const now = comparable(time);
  const dawn = comparable(weather.sunriseLocal);
  const dusk = comparable(weather.sunsetLocal);
  const hour = 3600_000;
  if (now < dawn || now >= dusk) return "Night";
  if (now < dawn + hour || now >= dusk - hour) return "Golden hour";
  return "Daylight";
}

export async function getTelemetry(): Promise<Telemetry> {
  const [weather, sightings] = await Promise.all([getWeather(), getSightings()]);
  const timestamp = Date.now();
  const time = localTime(timestamp);
  return {
    timestamp, localTime: time, timeZone: TIME_ZONE, weather, lighting: getLighting(time, weather),
    areaSightings: sightings?.entries ?? null, sightingsUpdatedAt: sightings?.updatedAt ?? null,
  };
}
