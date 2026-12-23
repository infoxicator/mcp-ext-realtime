import { useRealtimeApp } from "@mcp-realtime/ext-realtime/react";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import { Activity, Bookmark, Camera, ShieldCheck, Thermometer } from "lucide-react";
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { DirectFeed, directViewIn } from "./direct-client.js";
import type { DirectView, FeedCommand, FeedProtocol, FeedState, Footage, Weather } from "./protocol.js";

export const footageLabels: Record<Footage, string> = {
  loading: "Loading", live: "Live", recording: "Recording", archive: "Archive footage",
  "test-pattern": "Test pattern", unavailable: "Video unavailable",
};

/** How long the host gets to attach a realtime connection before the view opens the feed itself. */
const HOST_ATTACH_MS = 1_500;

/** A feed in the view: its video on a canvas, its latest state, and a way to send the user's input. */
export function useFeed<Conditions>(name: string, protocol: FeedProtocol<Conditions>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const frames = useRef(0);
  const [fps, setFps] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [scene, setScene] = useState<FeedState<Conditions>>();
  const [requested, setRequested] = useState<{ cameraId: string; conditions: Conditions | null }>();

  const [offer, setOffer] = useState<DirectView>();
  const [directOpen, setDirectOpen] = useState(false);
  const direct = useRef<DirectFeed>(undefined);

  const { app, error: appError } = useApp({
    appInfo: { name, version: "0.1.0" },
    capabilities: { availableDisplayModes: ["inline", "fullscreen"] },
    onAppCreated(app) {
      app.ontoolresult = (result) => {
        setOffer(directViewIn(result));
        const { data } = z.object({
          camera: z.object({ id: protocol.cameraIdSchema }), conditions: protocol.conditionsSchema,
        }).safeParse(result.structuredContent);
        if (data) setRequested({ cameraId: data.camera.id, conditions: data.conditions as Conditions });
      };
    },
  });

  const { attached, state, ended, sendApp, runCspExfilTest, lastCspTest } = useRealtimeApp({
    onApp: showState,
    onVideoFrame: ({ frame }) => showPicture(frame),
  });

  function showState(payload: unknown) {
    const { data } = protocol.serverMessageSchema.safeParse(payload);
    if (!data) return;
    setScene(data as FeedState<Conditions>);
    const target = canvas.current;
    if (data.footage === "loading" && target) {
      target.getContext("2d", { alpha: false })?.clearRect(0, 0, target.width, target.height);
      setFps(0);
    }
  }

  function showPicture(frame: ImageBitmap) {
    try {
      const target = canvas.current;
      if (!target) return;
      if (target.width !== frame.width || target.height !== frame.height) {
        target.width = frame.width;
        target.height = frame.height;
      }
      target.getContext("2d", { alpha: false })?.drawImage(frame, 0, 0);
      frames.current++;
    } finally {
      frame.close();
    }
  }

  // A host that owns the connection is always preferred.
  useEffect(() => {
    if (!app || !offer || attached) return;
    const timer = window.setTimeout(() => {
      direct.current = new DirectFeed(app, offer, { onOpen: setDirectOpen, onState: showState, onPicture: showPicture });
    }, HOST_ATTACH_MS);
    return () => {
      window.clearTimeout(timer);
      direct.current?.stop();
      direct.current = undefined;
      setDirectOpen(false);
    };
  }, [app, offer, attached]);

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

  const hosted = state === "open" && !!attached;
  const open = hosted || directOpen;
  const fullscreen = app?.getHostContext()?.availableDisplayModes?.includes("fullscreen");
  const active = open ? scene : undefined;
  return {
    canvas, now, active, open,
    fps: open ? fps : 0,
    cameraId: active?.cameraId ?? requested?.cameraId ?? protocol.cameraIdSchema.options[0],
    conditions: (active?.conditions ?? requested?.conditions) as Conditions | null | undefined,
    connection: directOpen ? "Connected directly" : { idle: "Waiting for host", open: "Connected", closed: "Disconnected" }[state],
    error: ended ? `Connection ended: ${ended}.` : attached ? undefined : appError?.message,
    send: (command: FeedCommand) => directOpen ? direct.current?.send(command) : sendApp(command),
    /** Fills the screen, if the host can. */
    expand: fullscreen ? () => void app?.requestDisplayMode({ mode: "fullscreen" }).catch(() => {}) : undefined,
    /** Not when the view has its own connection: the sandbox allows that one. */
    cspTest: offer && !attached ? undefined : { run: runCspExfilTest, result: lastCspTest },
  };
}

export function CspTest({ test }: { test: ReturnType<typeof useFeed>["cspTest"] }) {
  const [testing, setTesting] = useState(false);
  if (!test) return null;
  return (
    <>
      <button type="button" disabled={testing} onClick={() => {
        setTesting(true);
        void test.run().finally(() => setTesting(false));
      }}>
        <ShieldCheck size={15} aria-hidden="true" /><span>Test CSP (<code>connect-src 'none'</code>) Exfil</span>
      </button>
      {testing && <span role="status">Testing sandbox…</span>}
      {!testing && test.result && (
        <span role="status" className={test.result.blocked ? "pass" : "error"} title={test.result.detail}>
          {test.result.blocked ? "Direct fetch and WebSocket blocked" : "A direct connection succeeded"}
        </span>
      )}
    </>
  );
}

type Icon = ComponentType<{ size?: number }>;

export interface CameraViewOptions<Conditions> {
  name: string;
  icon: Icon;
  protocol: FeedProtocol<Conditions>;
  cameras: Record<string, { name: string; location: string }>;
  timeZone: string;
  timeZoneName: string;
  /** The kind of note besides a bookmark. */
  report: { kind: string; label: string; action: string; icon: Icon };
  notesTitle: string;
  weather: {
    title: string;
    of: (conditions: Conditions) => Weather | null;
    aside: (conditions: Conditions) => ReactNode;
    metrics: (weather: Weather) => Array<[name: string, value: string]>;
  };
  /** A second panel of conditions. */
  panel: (conditions: Conditions | null | undefined) => ReactNode;
}

export function Metrics({ values }: { values: Array<[name: string, value: string]> }) {
  return <dl className="metrics">{values.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;
}

function CameraView<Conditions>({ name, icon: AppIcon, protocol, cameras, ...options }: CameraViewOptions<Conditions>) {
  const feed = useFeed(name, protocol);
  const [note, setNote] = useState("");
  const { active, conditions, cameraId } = feed;
  const camera = cameras[cameraId];
  const { report } = options;
  const streaming = !!active && active.footage !== "loading" && active.footage !== "unavailable";
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: options.timeZone, timeStyle: "medium", hourCycle: "h23" });
  const weather = conditions && options.weather.of(conditions);

  function addNote(kind: string, text: string) {
    feed.send({ type: "feed:note", kind, text });
    setNote("");
  }

  return (
    <main>
      <header>
        <span className="header-icon"><AppIcon size={23} /></span>
        <h1>{name}</h1>
        <span className="connection" data-open={feed.open}><span />{feed.connection}</span>
      </header>

      <div className="layout">
        <section className="panel video" aria-label="Camera video">
          <div className="viewport">
            <canvas ref={feed.canvas} width={640} height={360} aria-label={camera.name} />
            <div className="video-top">
              <h2>{camera.name}</h2>
              {active && <span className="source" data-live={active.footage === "live"}>{footageLabels[active.footage]}</span>}
              {streaming && feed.fps > 0 && <span className="source">{feed.fps} fps</span>}
            </div>
            {!streaming && (
              <div className="placeholder" role="status"><Camera size={19} />{active?.footage === "unavailable" ? "Choose a camera to try again" : "Waiting for video"}</div>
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
            {Object.entries(cameras).map(([id, { name }]) => (
              <button key={id} type="button" aria-pressed={id === cameraId} disabled={!active}
                onClick={() => feed.send({ type: "feed:select_camera", cameraId: id })}>{name}</button>
            ))}
          </div>
          <div className="actions">
            <input aria-label={`${report.label} or bookmark note`} placeholder={`${report.label} or bookmark note`} value={note}
              maxLength={300} disabled={!active} onChange={(event) => setNote(event.currentTarget.value)} />
            <button type="button" className="primary" disabled={!active || !note.trim()} onClick={() => addNote(report.kind, note.trim())}>
              <report.icon size={15} />{report.action}
            </button>
            <button type="button" disabled={!active} onClick={() => addNote("bookmark", note.trim() || camera.name)}>
              <Bookmark size={15} />Bookmark
            </button>
          </div>
        </section>

        <aside>
          <section className="panel conditions">
            <h2><Thermometer size={17} />{options.weather.title}</h2>
            <div className="clock"><time>{clock.format(feed.now)}</time> <span>{options.timeZoneName}</span></div>
            {weather ? (
              <>
                <div className="weather-main">
                  <strong>{weather.temperatureC.toFixed(1)}°</strong>
                  <span>{weather.condition}<br />{options.weather.aside(conditions)}</span>
                </div>
                <Metrics values={options.weather.metrics(weather)} />
                <p className="small">Open-Meteo · {weather.sampledAtLocal.replace("T", " ")} {options.timeZoneName}</p>
              </>
            ) : <p className="empty">Weather unavailable</p>}
          </section>
          {options.panel(conditions)}
        </aside>
      </div>

      <section className="panel log">
        <h2><Activity size={17} />{options.notesTitle}</h2>
        {active?.notes.length ? (
          <ul>{[...active.notes].reverse().map((entry) => (
            <li key={entry.id}>
              {entry.kind === "bookmark" ? <Bookmark size={15} /> : <report.icon size={15} />}
              <div><strong>{entry.text}</strong><p>{entry.kind === "bookmark" ? "Bookmark" : report.label} · {cameras[entry.cameraId].name}</p></div>
              <span className="actor" data-actor={entry.by}>{entry.by === "model" ? "Model" : "Human"}</span>
              <time dateTime={new Date(entry.timestamp).toISOString()}>{clock.format(entry.timestamp)}</time>
            </li>
          ))}</ul>
        ) : <p className="empty">No notes yet</p>}
      </section>

      {feed.error && <p className="error" role="alert">{feed.error}</p>}
      <footer><CspTest test={feed.cspTest} /></footer>
    </main>
  );
}

export function renderCameraView<Conditions>(options: CameraViewOptions<Conditions>) {
  createRoot(document.getElementById("root")!).render(<CameraView {...options} />);
}
