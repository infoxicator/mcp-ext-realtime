import { useAppChannel } from "@mcp-realtime/ext-channels/react";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import { Activity as ActivityIcon, Bookmark, Camera, Binoculars, PawPrint, ShieldCheck, Thermometer } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import {
  APP_NAME, cameraIdSchema, cameras, commands, DEFAULT_CAMERA, serverMessageSchema, telemetrySchema,
  TIME_ABBR, TIME_ZONE, type Activity, type Command, type SceneState, type Telemetry,
} from "./protocol.js";
import "./styles.css";

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, timeStyle: "medium", hourCycle: "h23" });
const metadata = z.object({ cameraId: cameraIdSchema });
const toolResult = z.object({ camera: z.object({ id: cameraIdSchema }), telemetry: telemetrySchema });
const sourceLabels: Record<SceneState["source"], string> = {
  loading: "Loading", "configured-live": "Live", "configured-recording": "Recording", "youtube-live": "Live",
  archive: "Archive footage", fallback: "Offline test pattern", unavailable: "Video unavailable",
};

function Conditions({ telemetry, now }: { telemetry?: Telemetry | null; now: number }) {
  const weather = telemetry?.weather;
  return (
    <section className="panel conditions">
      <h2><Thermometer size={17} />Etosha conditions</h2>
      <div className="clock"><time>{clock.format(now)}</time> <span>{TIME_ABBR}</span></div>
      {weather ? (
        <>
          <div className="weather-main"><strong>{weather.temperatureC.toFixed(1)}°</strong><span>{weather.condition}<br />{telemetry?.lighting && <span className="lighting">{telemetry.lighting}</span>}</span></div>
          <dl className="metrics">
            <div><dt>Wind</dt><dd>{weather.windKmh} km/h</dd></div>
            <div><dt>Cloud cover</dt><dd>{weather.cloudCoverPercent}%</dd></div>
            <div><dt>Rain</dt><dd>{weather.precipitationMm} mm</dd></div>
            <div><dt>Humidity</dt><dd>{weather.humidityPercent}%</dd></div>
            <div><dt>Sunrise</dt><dd>{weather.sunriseLocal.slice(11)}</dd></div>
            <div><dt>Sunset</dt><dd>{weather.sunsetLocal.slice(11)}</dd></div>
          </dl>
          <p className="small">Open-Meteo · {weather.sampledAtLocal.replace("T", " ")} {TIME_ABBR}</p>
        </>
      ) : <p className="empty">Weather unavailable</p>}
    </section>
  );
}

function SecondaryConditions({ telemetry }: { telemetry?: Telemetry | null }) {
  const sightings = telemetry?.areaSightings;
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

function CameraApp() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const frames = useRef(0);
  const [fps, setFps] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [scene, setScene] = useState<SceneState>();
  const [toolData, setToolData] = useState<z.infer<typeof toolResult>>();
  const [telemetry, setTelemetry] = useState<Telemetry | null>();
  const [activity, setActivity] = useState<SceneState["activity"]>([]);
  const [note, setNote] = useState("");
  const [testing, setTesting] = useState(false);

  const { error: appError } = useApp({
    appInfo: { name: APP_NAME, version: "0.1.0" },
    capabilities: {},
    onAppCreated(app) {
      app.ontoolresult = (result) => {
        const parsed = toolResult.safeParse(result.structuredContent);
        if (parsed.success) setToolData(parsed.data);
      };
    },
  });

  const { attached, state, error, send, runCspExfilTest, lastCspTest } = useAppChannel({
    onData(payload, meta) {
      if (meta.sender !== "server") return;
      const parsed = serverMessageSchema.safeParse(payload);
      if (!parsed.success) return;

      const message = parsed.data;
      if (message.type === "scene:state") {
        setScene(message);
        setTelemetry(message.telemetry);
        setActivity(message.activity);
        if (message.source === "loading" && canvas.current) {
          const target = canvas.current;
          target.getContext("2d", { alpha: false })?.clearRect(0, 0, target.width, target.height);
          setFps(0);
        }
      } else if (message.type === "telemetry:update") {
        setTelemetry(message.telemetry);
      } else {
        setActivity((previous) => [...previous.slice(-19), message]);
      }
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
        frames.current++;
      } finally {
        frame.close();
      }
    },
  });

  useEffect(() => {
    let count = frames.current;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const current = performance.now();
      setNow(Date.now());
      setFps(Math.round(1000 * (frames.current - count) / (current - last)));
      count = frames.current;
      last = current;
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const onChannel = state === "open" && !!attached;
  const active = onChannel ? scene : undefined;
  const canControl = !!active;
  const attachedCamera = metadata.safeParse(attached?.meta);
  const cameraId = active?.cameraId ?? (attachedCamera.success ? attachedCamera.data.cameraId : toolData?.camera.id) ?? DEFAULT_CAMERA;
  const camera = cameras[cameraId];
  const conditions = (onChannel ? telemetry : null) ?? toolData?.telemetry;
  const connection = { idle: "Waiting for host", connecting: "Connecting", open: "Connected", closed: "Disconnected", error: "Connection error" }[state];
  const streaming = !!active && active.source !== "loading" && active.source !== "unavailable";

  function command(payload: Command) {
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

  function activityRow(type: SceneState["activity"][number]["type"], entry: Activity) {
    const isBookmark = type === "bookmark:added";
    return (
      <li key={entry.id}>
        {isBookmark ? <Bookmark size={15} /> : <PawPrint size={15} />}
        <div><strong>{entry.note}</strong><p>{isBookmark ? "Bookmark" : "Sighting"} · {cameras[entry.cameraId].name}</p></div>
        <span className="actor" data-actor={entry.actor}>{entry.actor === "model" ? "Model" : "Human"}</span>
        <time dateTime={new Date(entry.timestamp).toISOString()}>{clock.format(entry.timestamp)}</time>
      </li>
    );
  }

  return (
    <main>
      <header>
        <span className="header-icon"><Binoculars size={23} /></span>
        <h1>{APP_NAME}</h1>
        <span className="connection" data-open={onChannel}><span />{connection}</span>
      </header>

      <div className="layout">
        <section className="panel video" aria-label="Camera video">
          <div className="viewport">
            <canvas ref={canvas} width={640} height={360} aria-label={camera.name} />
            <div className="video-top">
              <h2>{camera.name}</h2>
              {active && <span className="source" data-live={active.source.endsWith("-live")}>{sourceLabels[active.source]}</span>}
              {streaming && fps > 0 && <span className="source">{fps} fps</span>}
            </div>
            {!streaming && (
              <div className="placeholder" role="status"><Camera size={19} />{active?.source === "unavailable" ? "Choose a camera to try again" : "Waiting for video"}</div>
            )}
          </div>
          <div className="caption">
            <div><strong>{active?.videoTitle ?? camera.name}</strong><p>{active?.location ?? camera.location}</p></div>
            {active?.credit && (
              <p className="credit">
                <a href={active.credit.page} target="_blank" rel="noreferrer">{active.credit.creator}</a>
                {" · "}<a href={active.credit.licenseUrl} target="_blank" rel="noreferrer">{active.credit.license}</a>
                {" · Muted, resized, looped"}
              </p>
            )}
          </div>
          <div className="presets" role="group" aria-label="Camera presets">
            {cameraIdSchema.options.map((id) => (
              <button key={id} type="button" aria-pressed={id === cameraId} disabled={!canControl}
                onClick={() => command({ type: commands.select, cameraId: id, actor: "human" })}>
                {cameras[id].name}
              </button>
            ))}
          </div>
          <div className="actions">
            <input aria-label="Species or bookmark note" placeholder="Species or bookmark note" value={note} maxLength={300} disabled={!canControl}
              onChange={(event) => setNote(event.currentTarget.value)} />
            <button type="button" className="primary" disabled={!canControl || !note.trim()} onClick={() => {
              command({ type: commands.log, species: note.trim(), actor: "human" });
              setNote("");
            }}>
              <PawPrint size={15} />Log sighting
            </button>
            <button type="button" disabled={!canControl} onClick={() => {
              command({ type: commands.bookmark, note: note.trim() || camera.name, actor: "human" });
              setNote("");
            }}>
              <Bookmark size={15} />Bookmark
            </button>
          </div>
        </section>

        <aside>
          <Conditions telemetry={conditions} now={now} />
          <SecondaryConditions telemetry={conditions} />
        </aside>
      </div>

      <section className="panel log">
        <h2><ActivityIcon size={17} />Sightings and bookmarks</h2>
        {active && activity.length ? (
          <ul>{[...activity].reverse().map(({ type, entry }) => activityRow(type, entry))}</ul>
        ) : <p className="empty">No session activity yet</p>}
      </section>

      {(error || (!attached && appError)) && <p className="error" role="alert">{error ?? appError?.message}</p>}
      <footer>
        <button type="button" disabled={testing} onClick={() => void testCsp()}>
          <ShieldCheck size={15} />Test CSP (<code>connect-src 'none'</code>) Exfil
        </button>
        {testing && <span role="status">Testing sandbox…</span>}
        {!testing && lastCspTest && (
          <span role="status" className={lastCspTest.blocked ? "pass" : "error"} title={lastCspTest.detail}>
            {lastCspTest.blocked ? "Direct fetch and WebSocket blocked" : "A direct connection succeeded"}
          </span>
        )}
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<CameraApp />);
