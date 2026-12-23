import { CspTest, useFeed } from "@mcp-realtime/video-feed/view";
import type { Footage } from "@mcp-realtime/video-feed/protocol";
import {
  Activity, Bookmark, Earth, Globe2, Maximize2, MoonStar, Radio, Satellite, Sun, Users,
} from "lucide-react";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { feeds, protocol, type FeedId, type IssPosition } from "./protocol.js";
import { worldOutline } from "./world-outline.js";
import "./styles.css";

const feedIcons = {
  "iss-earth-orbit": Earth,
  "nasa-artemis-moon": MoonStar,
  "nasa-solar-dynamics": Sun,
  "custom-live": Radio,
};
const footageLabels: Record<Footage, string> = {
  loading: "VIDEO DOWNLINK", live: "LIVE", recording: "RECORDING", archive: "NASA ARCHIVE",
  "test-pattern": "TEST PATTERN", unavailable: "VIDEO OFFLINE",
};
const actorLabels = { human: "Human", model: "Model" };
const timeFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC",
});
const quantity = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });

function clock(timestamp: number) {
  return `${timeFormat.format(timestamp)} UTC`;
}

function GroundTrack({ iss }: { iss?: IssPosition | null }) {
  const x = (iss?.longitude ?? 0) + 180;
  const y = 90 - (iss?.latitude ?? 0);
  return (
    <svg className="map" viewBox="0 0 360 180" role="img" aria-label={
      iss ? `ISS ground track at ${iss.latitude.toFixed(2)}°, ${iss.longitude.toFixed(2)}°` : "World map"
    }>
      <path className="meridians" d="M60 0V180 M120 0V180 M180 0V180 M240 0V180 M300 0V180 M0 45H360 M0 90H360 M0 135H360" />
      <path className="land" d={worldOutline} fillRule="evenodd" />
      {iss && (
        <g className={iss.visibility} transform={`translate(${x} ${y})`}>
          <circle className="orbit-halo" r="9" />
          <circle className="orbit-dot" r="3.4" />
        </g>
      )}
    </svg>
  );
}

function MissionControl() {
  const feed = useFeed("NASA Mission Control", protocol);
  const [note, setNote] = useState("");
  const { active, conditions, fps } = feed;
  const feedId = feed.cameraId as FeedId;
  const feedName = feeds[feedId].name;
  const live = fps > 0 && active?.footage === "live";
  const videoActive = fps > 0 && active?.footage !== "test-pattern";
  const iss = conditions?.iss;
  const positionStale = !!iss && feed.now - iss.timestamp > 15_000;
  const crew = conditions?.crew ?? [];
  const notes = active?.notes ?? [];
  const telemetry = [
    { title: "Latitude", value: iss?.latitude.toFixed(2), unit: "°" },
    { title: "Longitude", value: iss?.longitude.toFixed(2), unit: "°" },
    { title: "Altitude", value: iss?.altitudeKm.toFixed(1), unit: " km" },
    { title: "Speed", value: iss && quantity.format(iss.velocityKmh), unit: " km/h" },
  ];

  return (
    <main className="mission">
      <header className="header">
        <div className="identity">
          <div className="mission-icon"><Satellite size={25} aria-hidden="true" /></div>
          <div>
            <h1>NASA Mission Control</h1>
            <p>Video downlink &amp; ISS telemetry</p>
          </div>
        </div>
        <span className="connection" data-open={feed.open} role="status">
          <span className="status-dot" />{feed.connection}
        </span>
      </header>

      <div className="mission-grid">
        <section className="panel video" aria-label="NASA video">
          <div className="viewport">
            <canvas ref={feed.canvas} width={640} height={360} aria-label={`Video from ${feedName}`} />
            <div className="video-heading">
              <span className="source" data-live={live}>
                <span className="status-dot" />
                {footageLabels[active && fps > 0 ? active.footage : "loading"]}
              </span>
              <h2>{feedName}</h2>
              <span className="fps">{fps} FPS</span>
            </div>
            {!videoActive && (
              <div className="video-placeholder">
                <Radio size={32} aria-hidden="true" />
                {active?.footage === "test-pattern" ? "Video source unavailable" : feed.open ? "Acquiring video" : feed.connection}
              </div>
            )}
            <div className="hud" aria-label="ISS orbital telemetry">
              {telemetry.map(({ title, value, unit }) => (
                <div key={title}>
                  <span>{title}</span>
                  <strong>{value ?? "—"}{value && <small>{unit}</small>}</strong>
                </div>
              ))}
            </div>
          </div>

          <div className="video-details">
            <div className="feed-title">
              {active?.videoTitle && <p title={active.videoTitle}>{active.videoTitle}</p>}
            </div>
            {feed.expand && (
              <button type="button" onClick={feed.expand}><Maximize2 size={15} aria-hidden="true" />Full screen</button>
            )}
            <button
              className="primary"
              type="button"
              disabled={!active}
              onClick={() => {
                feed.send({ type: "feed:note", kind: "bookmark", text: note.trim() || feedName });
                setNote("");
              }}
            >
              <Bookmark size={15} aria-hidden="true" />Bookmark Sighting
            </button>
          </div>

          <div className="video-controls">
            <div className="feeds" aria-label="Video feeds">
              {(Object.keys(feeds) as FeedId[]).filter((id) => id !== "custom-live" || feedId === id).map((id) => {
                const FeedIcon = feedIcons[id];
                return (
                  <button key={id} type="button" aria-pressed={feedId === id} disabled={!active}
                    onClick={() => feed.send({ type: "feed:select_camera", cameraId: id })}>
                    <FeedIcon size={15} aria-hidden="true" />{feeds[id].name}
                  </button>
                );
              })}
            </div>
            <label className="note">
              <Bookmark size={14} aria-hidden="true" />
              <input aria-label="Bookmark note" placeholder="Add a bookmark note" maxLength={300}
                value={note} onChange={(event) => setNote(event.currentTarget.value)} disabled={!active} />
            </label>
          </div>
        </section>

        <aside className="side">
          <section className="panel tracker">
            <div className="panel-heading">
              <h2><Globe2 size={16} aria-hidden="true" />ISS ground track</h2>
            </div>
            <GroundTrack iss={iss} />
            <div className="position">
              <span>{[iss?.countryCode, iss?.timezoneId].filter(Boolean).join(" · ") || "Region unavailable"}</span>
              {iss && (
                <span className="visibility" data-visibility={iss.visibility}>
                  {iss.visibility === "daylight" ? <Sun size={12} /> : <MoonStar size={12} />}
                  {iss.visibility === "daylight" ? "Daylight" : "Eclipsed"}
                </span>
              )}
            </div>
            {iss && <div className="observed">{positionStale ? "Last known position" : "Position sampled"} · {clock(iss.timestamp)}</div>}
          </section>

          <section className="panel crew-panel">
            <div className="panel-heading">
              <h2><Users size={16} aria-hidden="true" />ISS Crew</h2>
              {crew.length > 0 && <span className="crew-count">{crew.length} listed</span>}
            </div>
            {crew.length > 0 ? (
              <ul className="crew">
                {crew.map((name) => <li key={name}>{name}</li>)}
              </ul>
            ) : <p className="empty">Crew manifest unavailable</p>}
            {conditions?.crewSource === "open-notify" && <p className="observed">Open Notify roster · current status unverified</p>}
          </section>
        </aside>
      </div>

      <section className="panel log">
        <div className="panel-heading">
          <h2><Activity size={16} aria-hidden="true" />Flags and bookmarks</h2>
        </div>
        {notes.length > 0 ? (
          <ul className="bookmarks" aria-label="Recent notes">
            {notes.slice(-6).reverse().map((entry) => (
              <li key={entry.id} data-actor={entry.by}>
                <Bookmark size={14} aria-hidden="true" />
                <span className="actor">{entry.by === "human" ? "Human" : "Model"}</span>
                <span>{entry.text}</span>
                <span className="coordinates">{entry.detail ?? "Position unavailable"}</span>
                <time dateTime={new Date(entry.timestamp).toISOString()}>{clock(entry.timestamp)}</time>
              </li>
            ))}
          </ul>
        ) : <p className="empty">No notes yet</p>}
      </section>

      {feed.error && <p className="error" role="alert">{feed.error}</p>}
      <footer className="sandbox"><CspTest test={feed.cspTest} /></footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<MissionControl />);
