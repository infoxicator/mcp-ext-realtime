import { useRealtimeApp } from "@mcp-realtime/ext-realtime/react";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import {
  Activity, Bookmark, Earth, Globe2, MoonStar, Radio, RefreshCw, Satellite, ShieldCheck, Sun, Users,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import {
  DEFAULT_FEED, feedIdSchema, feedTitles, sceneStateSchema, type IssPosition, type NasaCommand,
  type FeedId, type SceneState,
} from "./protocol.js";
import { worldOutline } from "./world-outline.js";
import "./styles.css";

const feedMetadata = z.object({ id: feedIdSchema, customConfigured: z.boolean().optional() });
const connectResult = z.object({ feed: feedMetadata });
const feedIcons = {
  "iss-earth-orbit": Earth,
  "nasa-artemis-moon": MoonStar,
  "nasa-solar-dynamics": Sun,
  "custom-live": Radio,
};
const sourceLabels = { "nasa-live-hls": "NASA LIVE", "nasa-cdn-video": "NASA ARCHIVE", fallback: "VIDEO OFFLINE" };
const actors = ["human", "model"] as const;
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
  const canvas = useRef<HTMLCanvasElement>(null);
  const frameCount = useRef(0);
  const [fps, setFps] = useState(0);
  const [scene, setScene] = useState<SceneState>();
  const [requestedFeed, setRequestedFeed] = useState<FeedId>();
  const [note, setNote] = useState("");
  const [testing, setTesting] = useState(false);

  const { error: appError } = useApp({
    appInfo: { name: "NASA Mission Control", version: "0.1.0" },
    capabilities: {},
    onAppCreated(app) {
      app.ontoolresult = (result) => {
        const parsed = connectResult.safeParse(result.structuredContent);
        if (parsed.success) setRequestedFeed(parsed.data.feed.id);
      };
    },
  });

  const { attached, state, error, send, runCspExfilTest, lastCspTest } = useRealtimeApp({
    onData(payload, meta) {
      if (meta.sender !== "server") return;
      const parsed = sceneStateSchema.safeParse(payload);
      if (parsed.success) setScene(parsed.data);
    },
    onVideoFrame({ frame }) {
      try {
        const target = canvas.current;
        if (!target) return;
        if (target.width !== frame.width || target.height !== frame.height) {
          target.width = frame.width;
          target.height = frame.height;
        }
        const context = target.getContext("2d", { alpha: false });
        if (!context) return;
        context.drawImage(frame, 0, 0);
        frameCount.current += 1;
      } finally {
        frame.close();
      }
    },
  });

  useEffect(() => {
    let previousCount = frameCount.current;
    let previousTime = performance.now();
    const timer = window.setInterval(() => {
      const count = frameCount.current;
      const now = performance.now();
      setFps(Math.round(1000 * (count - previousCount) / (now - previousTime)));
      previousCount = count;
      previousTime = now;
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const metadata = feedMetadata.safeParse(attached?.meta);
  const activeScene = attached && state === "open" ? scene : undefined;
  const feedId = activeScene?.cameraId ?? (metadata.success ? metadata.data.id : requestedFeed) ?? DEFAULT_FEED;
  const feedName = activeScene?.cameraName ?? feedTitles[feedId];
  const canControl = state === "open" && !!activeScene;
  const frameRate = state === "open" ? fps : 0;
  const live = frameRate > 0 && activeScene?.source === "nasa-live-hls";
  const videoActive = frameRate > 0 && activeScene?.source !== "fallback";
  const connection = {
    idle: "Waiting for host",
    connecting: "Connecting",
    open: "Source open",
    closed: "Disconnected",
    error: "Connection error",
  }[state];
  const iss = activeScene?.iss;
  const positionStale = !!iss && Date.now() - iss.timestamp > 15_000;
  const crew = activeScene?.crew ?? [];
  const bookmarks = activeScene?.bookmarks ?? [];
  const telemetry = [
    { title: "Latitude", value: iss?.latitude.toFixed(2), unit: "°" },
    { title: "Longitude", value: iss?.longitude.toFixed(2), unit: "°" },
    { title: "Altitude", value: iss?.altitudeKm.toFixed(1), unit: " km" },
    { title: "Speed", value: iss && quantity.format(iss.velocityKmh), unit: " km/h" },
  ];

  function command(payload: NasaCommand) {
    send(payload);
  }

  async function testCsp() {
    setTesting(true);
    try {
      await runCspExfilTest();
    } finally {
      setTesting(false);
    }
  }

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
        <span className="connection" data-open={state === "open"} role="status">
          <span className="status-dot" />{connection}
        </span>
      </header>

      <div className="mission-grid">
        <section className="panel video" aria-label="NASA video">
          <div className="viewport">
            <canvas ref={canvas} width={640} height={360} aria-label={`Video from ${feedName}`} />
            <div className="video-heading">
              <span className="source" data-live={live}>
                <span className="status-dot" />
                {activeScene?.source && frameRate > 0 ? sourceLabels[activeScene.source] : "VIDEO DOWNLINK"}
              </span>
              <h2>{feedName}</h2>
              <span className="fps">{frameRate} FPS</span>
            </div>
            {!videoActive && (
              <div className="video-placeholder">
                <Radio size={32} aria-hidden="true" />
                {frameRate > 0 ? "Video source unavailable" : state === "open" ? "Acquiring video" : connection}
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
            {activeScene?.anomaly && <div className="anomaly" role="status">{activeScene.anomaly}</div>}
          </div>

          <div className="video-details">
            <div className="feed-title">
              {activeScene && <p title={activeScene.videoTitle}>{activeScene.videoTitle}</p>}
            </div>
            <button
              className="primary"
              type="button"
              disabled={!canControl}
              onClick={() => {
                command({ type: "nasa:bookmark", note: note.trim() || feedName, actor: "human" });
                setNote("");
              }}
            >
              <Bookmark size={15} aria-hidden="true" />Bookmark Sighting
            </button>
          </div>

          <div className="video-controls">
            <div className="feeds" aria-label="Video feeds">
              {feedIdSchema.options.filter((id) =>
                id !== "custom-live" || feedId === id || (metadata.success && metadata.data.customConfigured),
              ).map((id) => {
                const FeedIcon = feedIcons[id];
                return (
                  <button key={id} type="button" aria-pressed={feedId === id} disabled={!canControl}
                    onClick={() => command({ type: "nasa:select_feed", feedId: id, actor: "human" })}>
                    <FeedIcon size={15} aria-hidden="true" />{feedTitles[id]}
                  </button>
                );
              })}
            </div>
            <label className="note">
              <Bookmark size={14} aria-hidden="true" />
              <input aria-label="Bookmark note" placeholder="Add a bookmark note" maxLength={300}
                value={note} onChange={(event) => setNote(event.currentTarget.value)} disabled={!canControl} />
            </label>
          </div>
        </section>

        <aside className="side">
          <section className="panel tracker">
            <div className="panel-heading">
              <h2><Globe2 size={16} aria-hidden="true" />ISS ground track</h2>
              <button type="button" className="icon-button" title="Refresh ISS telemetry"
                aria-label="Refresh ISS telemetry" disabled={!canControl}
                onClick={() => command({ type: "nasa:refresh_telemetry", actor: "human" })}>
                <RefreshCw size={15} aria-hidden="true" />
              </button>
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
            {activeScene?.crewSource === "open-notify" && <p className="observed">Open Notify roster · current status unverified</p>}
          </section>
        </aside>
      </div>

      <section className="panel log">
        <div className="panel-heading">
          <h2><Activity size={16} aria-hidden="true" />Session activity</h2>
        </div>
        <div className="actors">
          {actors.map((actor) => {
            const action = activeScene?.lastActions[actor];
            return (
              <div className="action" data-actor={actor} key={actor}>
                <span className="actor">{actorLabels[actor]}</span>
                <span>{action?.label ?? "No action yet"}</span>
                {action && <time dateTime={new Date(action.timestamp).toISOString()}>{clock(action.timestamp)}</time>}
              </div>
            );
          })}
        </div>
        {bookmarks.length > 0 && (
          <ul className="bookmarks" aria-label="Recent sighting bookmarks">
            {bookmarks.slice(-4).reverse().map((bookmark) => (
              <li key={bookmark.id} data-actor={bookmark.actor}>
                <Bookmark size={14} aria-hidden="true" />
                <span className="actor">{actorLabels[bookmark.actor]}</span>
                <span>{bookmark.note}</span>
                <span className="coordinates">{bookmark.lat !== null && bookmark.lon !== null
                  ? `${bookmark.lat.toFixed(2)}°, ${bookmark.lon.toFixed(2)}°` : "Position unavailable"}</span>
                <time dateTime={new Date(bookmark.timestamp).toISOString()}>{clock(bookmark.timestamp)}</time>
              </li>
            ))}
          </ul>
        )}
      </section>

      {(error || (!attached && appError)) && <p className="error" role="alert">{error ?? appError?.message}</p>}
      <footer className="sandbox">
        <button type="button" disabled={testing} onClick={() => void testCsp()}>
          <ShieldCheck size={15} aria-hidden="true" />
          <span>Test CSP (<code>connect-src 'none'</code>) Exfil</span>
        </button>
        {testing && <span role="status">Testing sandbox…</span>}
        {!testing && lastCspTest && (
          <span role="status" className={lastCspTest.blocked ? "test-pass" : "error"} title={lastCspTest.detail}>
            {lastCspTest.blocked ? "Direct fetch and WebSocket blocked" : "A direct connection succeeded"}
            {videoActive && " · Video still streaming"}
          </span>
        )}
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<MissionControl />);
