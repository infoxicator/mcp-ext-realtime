import { z } from "zod";
import { cached, fetchJson } from "./fetch.js";
import type { Weather } from "./protocol.js";

/** WMO weather codes. */
const conditionNames: Record<number, string> = {
  0: "Clear", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
  45: "Fog", 48: "Rime fog",
  51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle",
  61: "Light rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain",
  71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains",
  80: "Light showers", 81: "Showers", 82: "Heavy showers", 85: "Snow showers", 86: "Heavy snow showers",
  95: "Thunderstorms", 96: "Thunderstorms with hail", 99: "Thunderstorms with heavy hail",
};

const currentSchema = z.object({
  temperature_2m: z.number(),
  apparent_temperature: z.number(),
  relative_humidity_2m: z.number(),
  weather_code: z.number(),
  wind_speed_10m: z.number(),
  precipitation: z.number(),
  visibility: z.number().nullable(),
  cloud_cover: z.number(),
});
const forecastSchema = z.object({
  current: currentSchema.extend({ time: z.string() }),
  daily: z.object({ sunrise: z.tuple([z.string()]), sunset: z.tuple([z.string()]) }),
});

/** The current weather at a place, from Open-Meteo. */
export function openMeteo(place: { latitude: string; longitude: string; timezone: string }) {
  return cached(async (): Promise<Weather> => {
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.search = new URLSearchParams({
      ...place, current: Object.keys(currentSchema.shape).join(","), daily: "sunrise,sunset", forecast_days: "1",
    }).toString();
    const { current, daily } = await fetchJson(url, forecastSchema);
    return {
      sampledAtLocal: current.time,
      temperatureC: current.temperature_2m,
      feelsLikeC: current.apparent_temperature,
      humidityPercent: current.relative_humidity_2m,
      condition: conditionNames[current.weather_code] ?? "Unknown",
      windKmh: current.wind_speed_10m,
      precipitationMm: current.precipitation,
      visibilityM: current.visibility,
      cloudCoverPercent: current.cloud_cover,
      sunriseLocal: daily.sunrise[0],
      sunsetLocal: daily.sunset[0],
    };
  }, 60_000, 30_000);
}

/** Rounded, so that it changes only when the weather does. */
export function describeWeather(weather: Weather | null): string {
  if (!weather) return "weather unavailable";
  return `${weather.condition.toLowerCase()}, ${Math.round(weather.temperatureC)}°C, wind ${Math.round(weather.windKmh / 5) * 5} km/h`;
}

export function localTime(timeZone: string): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" }).format(Date.now());
}
