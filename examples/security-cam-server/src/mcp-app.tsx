import { useRealtimeApp } from "@mcp-realtime/ext-realtime/react";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Crosshair, Focus, Lightbulb,
  Minus, Plus, ShieldCheck, Video,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import {
  cameraIdSchema, ptzLabels, sceneEvents, sceneStateSchema, sourceSchema,
  type CameraCommand, type SceneEvent, type SceneState,
} from "./camera.js";
import "./styles.css";

const cameraSchema = z.object({ id: cameraIdSchema, name: z.string(), source: sourceSchema });
const toolResultSchema = z.object({ camera: cameraSchema });
const inputs = [
  { direction: "up", Icon: ArrowUp },
  { direction: "left", Icon: ArrowLeft },
  { direction: "reset", Icon: Focus },
  { direction: "right", Icon: ArrowRight },
  { direction: "down", Icon: ArrowDown },
  { direction: "zoom_out", Icon: Minus },
  { direction: "zoom_in", Icon: Plus },
] as const;
const eventInputs: SceneEvent[] = ["person_at_door", "delivery_van", "package_left", "motion_alert", "clear"];
const sourceLabels = { sim: "Simulation", webcam: "Webcam", screen: "Screen capture", rtsp: "RTSP camera" };
const actorLabels = { human: "Human", model: "Model" } as const;
const actors = ["human", "model"] as const;

function SecurityCamera() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const frameCount = useRef(0);
  const [stats, setStats] = useState({ count: 0, fps: 0 });
  const [scene, setScene] = useState<SceneState>();
  const [requestedCamera, setRequestedCamera] = useState<z.infer<typeof cameraSchema>>();
  const [testing, setTesting] = useState(false);

  const { error: appError } = useApp({
    appInfo: { name: "Security camera", version: "0.1.0" },
    capabilities: {},
    onAppCreated(app) {
      app.ontoolresult = (result) => {
        const parsed = toolResultSchema.safeParse(result.structuredContent);
        if (parsed.success) setRequestedCamera(parsed.data.camera);
      };
    },
  });

  const { attached, state, ended, sendApp: send, runCspExfilTest, lastCspTest } = useRealtimeApp({
    onApp(payload) {
      const next = sceneStateSchema.safeParse(payload);
      if (next.success) setScene(next.data);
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
  const error = ended && `Connection ended: ${ended}.`;

  useEffect(() => {
    let previousCount = frameCount.current;
    let previousTime = performance.now();
    const timer = window.setInterval(() => {
      const count = frameCount.current;
      const now = performance.now();
      const fps = Math.round(1000 * (count - previousCount) / (now - previousTime));
      setStats({ count, fps });
      previousCount = count;
      previousTime = now;
    }, 500);
    return () => window.clearInterval(timer);
  }, []);

  const cameraName = scene?.cameraName ?? requestedCamera?.name ?? "Security camera";
  const cameraId = scene?.cameraId ?? requestedCamera?.id;
  const source = scene?.source ?? requestedCamera?.source;
  const canControl = state === "open" && scene?.source === "sim";
  const live = state === "open" && stats.fps > 0;
  const stateText = live ? "Live" : state === "open" ? "Waiting for video" : ({
    idle: "Waiting for host", closed: "Disconnected",  } as const)[state];
  const showVideo = state === "open" && stats.count > 0;

  function command(payload: CameraCommand) {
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
    <main className="camera-monitor">
      <header className="header">
        <div className="camera-title">
          <div className="camera-icon"><Video size={21} aria-hidden="true" /></div>
          <div>
            <h1>{cameraName}</h1>
            {cameraId && <p className="camera-id">{cameraId}</p>}
          </div>
        </div>
        <span className={`connection ${live ? "is-live" : ""}`} role="status">
          <span className="indicator" />{stateText}
        </span>
      </header>

      <div className="monitor-grid">
        <section className="feed" aria-label="Camera video">
          <div className="viewport">
            <canvas ref={canvas} width={640} height={360} aria-label={`Video from ${cameraName}`} />
            {!showVideo && (
              <div className="waiting">
                <Video size={28} aria-hidden="true" />
                <span>{stateText}</span>
              </div>
            )}
            <div className="feed-top">
              {live && <span className="recording"><span className="indicator" />REC</span>}
              {scene?.spotlight && (
                <span className="spotlight"><Lightbulb size={13} aria-hidden="true" /> Spotlight</span>
              )}
            </div>
            {showVideo && <Crosshair className="crosshair" size={32} aria-hidden="true" />}
            {scene?.anomaly && <div className="anomaly" role="status">{scene.anomaly}</div>}
          </div>

          <div className="feed-stats">
            {source && <span>{sourceLabels[source]}</span>}
            <span>{stats.fps} FPS</span>
            <span>{stats.count.toLocaleString()} frames</span>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          {!attached && appError && <p className="error" role="alert">{appError.message}</p>}
          <div className="actors" aria-label="Latest camera actions">
            {actors.map((actor) => (
              <div className={`action ${actor}`} key={actor}>
                <span className="actor-label">{actorLabels[actor]}</span>
                <span>{scene?.lastActions[actor]?.label ?? "No action yet"}</span>
              </div>
            ))}
          </div>
          {!!scene?.flags.length && (
            <ul className="flags" aria-label="Flagged by the model">
              {scene.flags.map(({ note, timestamp }) => (
                <li key={timestamp}><time>{new Date(timestamp).toLocaleTimeString()}</time> {note}</li>
              ))}
            </ul>
          )}
        </section>

        <aside className="controls" aria-label="Camera controls">
          <section className="control-section">
            <h2>Pan, tilt &amp; zoom</h2>
            <div className="ptz-pad">
              {inputs.map(({ direction, Icon }) => (
                <button
                  key={direction}
                  className={direction}
                  type="button"
                  title={ptzLabels[direction]}
                  aria-label={ptzLabels[direction]}
                  disabled={!canControl}
                  onClick={() => command({ type: "ptz:move", direction })}
                >
                  <Icon size={17} aria-hidden="true" />
                </button>
              ))}
            </div>
            <div className="ptz-values">
              <span>Pan <strong>{scene?.ptz.pan ?? 0}°</strong></span>
              <span>Tilt <strong>{scene?.ptz.tilt ?? 0}°</strong></span>
              <span>Zoom <strong>{scene?.ptz.zoom ?? 1}×</strong></span>
            </div>
            <button
              className="spotlight-toggle"
              type="button"
              disabled={!canControl}
              aria-pressed={!!scene?.spotlight}
              onClick={() => command({ type: "camera:spotlight", enabled: !scene?.spotlight })}
            >
              <Lightbulb size={16} aria-hidden="true" />
              Spotlight
              <span className="toggle-state">{scene?.spotlight ? "On" : "Off"}</span>
            </button>
          </section>

          <section className="control-section">
            <h2>Simulate a scene event</h2>
            <div className="scene-buttons">
              {eventInputs.map((event) => (
                <button
                  key={event}
                  type="button"
                  disabled={!canControl}
                  onClick={() => command({ type: "scene:inject_event", event })}
                >{sceneEvents[event]}</button>
              ))}
            </div>
          </section>
        </aside>
      </div>

      <footer className="sandbox">
        <button type="button" disabled={testing} onClick={() => void testCsp()}>
          <ShieldCheck size={16} aria-hidden="true" />
          Test CSP (<code>connect-src 'none'</code>) Exfil
        </button>
        {testing && <span role="status">Testing sandbox…</span>}
        {!testing && lastCspTest && (
          <span role="status" className={lastCspTest.blocked ? "test-pass" : "error"} title={lastCspTest.detail}>
            {lastCspTest.blocked ? "Direct fetch and WebSocket blocked" : "A direct connection succeeded"}
            {live && " · Video still live"}
          </span>
        )}
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<SecurityCamera />);
