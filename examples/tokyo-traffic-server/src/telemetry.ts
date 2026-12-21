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

const coordinates = { latitude: "35.6595", longitude: "139.7004" };
const weatherFields = z.object({
  temperature_2m: z.number(),
  apparent_temperature: z.number(),
  weather_code: z.number(),
  wind_speed_10m: z.number(),
  precipitation: z.number(),
  visibility: z.number().nullable(),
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
    feelsLikeC: current.apparent_temperature,
    condition: conditions[current.weather_code] ?? "Unknown",
    weatherCode: current.weather_code,
    windKmh: current.wind_speed_10m,
    precipitationMm: current.precipitation,
    visibilityM: current.visibility,
    cloudCoverPercent: current.cloud_cover,
    isDay: current.is_day === 1,
    sunriseLocal: daily.sunrise[0],
    sunsetLocal: daily.sunset[0],
  };
}, 60_000, 30_000);

const getAirQuality = cached(async () => {
  const url = openMeteoUrl("https://air-quality-api.open-meteo.com/v1/air-quality", {
    current: "pm2_5,us_aqi",
  });
  const { current } = await fetchJson(url, z.object({
    current: z.object({ time: z.string(), pm2_5: z.number().nullable(), us_aqi: z.number().nullable() }),
  }));
  return { sampledAtLocal: current.time, pm25: current.pm2_5, usAqi: current.us_aqi };
}, 5 * 60_000, 60_000);

export async function getTelemetry(): Promise<Telemetry> {
  const [weather, airQuality] = await Promise.all([getWeather(), getAirQuality()]);
  const timestamp = Date.now();
  return { timestamp, localTime: localTime(timestamp), timeZone: TIME_ZONE, weather, airQuality };
}
