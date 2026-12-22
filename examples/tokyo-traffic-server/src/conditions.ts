import { cached, describeWeather, fetchJson, localTime, openMeteo } from "@mcp-realtime/video-feed/server";
import { z } from "zod";
import { TIME_ABBR, TIME_ZONE, type Conditions } from "./protocol.js";

const place = { latitude: "35.6595", longitude: "139.7004", timezone: TIME_ZONE };
const getWeather = openMeteo(place);

const airSchema = z.object({
  current: z.object({ time: z.string(), pm2_5: z.number().nullable(), us_aqi: z.number().nullable() }),
});
const getAirQuality = cached(async () => {
  const url = new URL("https://air-quality-api.open-meteo.com/v1/air-quality");
  url.search = new URLSearchParams({ ...place, current: "pm2_5,us_aqi" }).toString();
  const { current } = await fetchJson(url, airSchema);
  return { sampledAtLocal: current.time, pm25: current.pm2_5, usAqi: current.us_aqi };
}, 5 * 60_000, 60_000);

export async function getConditions(): Promise<Conditions> {
  const [weather, airQuality] = await Promise.all([getWeather(), getAirQuality()]);
  return { weather: weather ?? null, airQuality: airQuality ?? null };
}

export function describeConditions({ weather, airQuality }: Conditions, detail: "brief" | "full") {
  const now = `Tokyo: ${describeWeather(weather)}${airQuality?.usAqi == null ? "" : `, US air quality index ${airQuality.usAqi}`}.`;
  return detail === "full" ? `${localTime(TIME_ZONE)} ${TIME_ABBR}. ${now}` : now;
}
