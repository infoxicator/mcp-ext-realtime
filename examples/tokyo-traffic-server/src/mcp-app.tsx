import { Metrics, renderCameraView } from "@mcp-realtime/video-feed/view";
import { Flag, TrafficCone } from "lucide-react";
import { APP_NAME, cameras, protocol, TIME_ABBR, TIME_ZONE, type Conditions } from "./protocol.js";
import "@mcp-realtime/video-feed/styles.css";
import "./styles.css";

function AirQuality({ air }: { air?: Conditions["airQuality"] }) {
  return (
    <section className="panel conditions">
      <h2>Air quality</h2>
      {air ? (
        <>
          <Metrics values={[["US AQI", String(air.usAqi ?? "—")], ["PM₂.₅", air.pm25 === null ? "—" : `${air.pm25} μg/m³`]]} />
          <p className="small">Open-Meteo · {air.sampledAtLocal.replace("T", " ")} {TIME_ABBR}</p>
        </>
      ) : <p className="empty">Air quality unavailable</p>}
    </section>
  );
}

renderCameraView({
  name: APP_NAME, icon: TrafficCone, protocol, cameras, timeZone: TIME_ZONE, timeZoneName: TIME_ABBR,
  report: { kind: "incident", label: "Incident", action: "Flag incident", icon: Flag },
  notesTitle: "Incidents and bookmarks",
  weather: {
    title: "Tokyo conditions",
    of: ({ weather }) => weather,
    aside: ({ weather }) => weather && `Feels like ${weather.feelsLikeC.toFixed(1)}°C`,
    metrics: (weather) => [
      ["Wind", `${weather.windKmh} km/h`], ["Cloud cover", `${weather.cloudCoverPercent}%`],
      ["Rain", `${weather.precipitationMm} mm`],
      ["Visibility", weather.visibilityM === null ? "—" : `${(weather.visibilityM / 1000).toFixed(1)} km`],
      ["Sunrise", weather.sunriseLocal.slice(11)], ["Sunset", weather.sunsetLocal.slice(11)],
    ],
  },
  panel: (conditions) => <AirQuality air={conditions?.airQuality} />,
});
