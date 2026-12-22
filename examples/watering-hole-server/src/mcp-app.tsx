import { renderCameraView } from "@mcp-realtime/video-feed/view";
import { Binoculars, PawPrint } from "lucide-react";
import { APP_NAME, cameras, protocol, TIME_ABBR, TIME_ZONE, type Conditions } from "./protocol.js";
import "@mcp-realtime/video-feed/styles.css";
import "./styles.css";

function Sightings({ sightings }: { sightings?: Conditions["areaSightings"] }) {
  return (
    <section className="panel conditions">
      <h2>Recent Etosha wildlife</h2>
      {sightings?.length ? (
        <ul className="species">{sightings.map((item) => (
          <li key={item.id}>
            <a href={item.url} target="_blank" rel="noreferrer" title={item.scientificName}>{item.species}</a>
            <time dateTime={item.observedOn}>{item.observedOn}</time>
          </li>
        ))}</ul>
      ) : <p className="empty">{sightings ? "No recent species reports" : "Area sightings unavailable"}</p>}
      <p className="small">iNaturalist · Within 120 km of Etosha</p>
    </section>
  );
}

renderCameraView({
  name: APP_NAME, icon: Binoculars, protocol, cameras, timeZone: TIME_ZONE, timeZoneName: TIME_ABBR,
  report: { kind: "sighting", label: "Sighting", action: "Log sighting", icon: PawPrint },
  notesTitle: "Sightings and bookmarks",
  weather: {
    title: "Etosha conditions",
    of: ({ weather }) => weather,
    aside: ({ lighting }) => lighting && <span className="lighting">{lighting}</span>,
    metrics: (weather) => [
      ["Wind", `${weather.windKmh} km/h`], ["Cloud cover", `${weather.cloudCoverPercent}%`],
      ["Rain", `${weather.precipitationMm} mm`], ["Humidity", `${weather.humidityPercent}%`],
      ["Sunrise", weather.sunriseLocal.slice(11)], ["Sunset", weather.sunsetLocal.slice(11)],
    ],
  },
  panel: (conditions) => <Sightings sightings={conditions?.areaSightings} />,
});
