import { useRealtimeApp } from "@mcp-realtime/ext-realtime/react";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import { ArrowLeft, ArrowRight, CornerDownLeft, MousePointer2, RotateCw } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  serverMessageSchema, VIEWPORT, type BrowserState, type CommandInput, type Controller, type Cursor,
} from "./protocol.js";
import "./styles.css";

const appInfo = { name: "Live remote browser", version: "0.1.0" };
const controllers: Controller[] = ["human", "shared", "agent"];
const engineLabels = { starting: "Starting", chromium: "Chromium", fallback: "Offline renderer", unavailable: "Unavailable" };

function CursorOverlay({ cursor, click, actor, viewport }: {
  cursor: Cursor | null;
  click: Cursor | null;
  actor: "human" | "agent";
  viewport: BrowserState["viewport"];
}) {
  const position = (point: Cursor) => ({
    left: `${100 * point.x / viewport.width}%`, top: `${100 * point.y / viewport.height}%`,
  });
  return (
    <div className="pointers" data-actor={actor} aria-hidden="true">
      {click && <i key={click.timestamp} className="click-ring" style={position(click)} />}
      {cursor && <span className="cursor" style={position(cursor)}>
        <MousePointer2 size={16} fill="currentColor" />
        <span>{actor === "human" ? "Human" : "Agent"}</span>
      </span>}
    </div>
  );
}

function BrowserApp() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewportFocus = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const lastMove = useRef(0);
  const hasFrame = useRef(false);
  const [videoReady, setVideoReady] = useState(false);
  const [browser, setBrowser] = useState<BrowserState>();
  const [urlDraft, setUrlDraft] = useState<string>();
  const [actionError, setActionError] = useState("");
  const [testingCsp, setTestingCsp] = useState(false);
  const { error: appError } = useApp({ appInfo, capabilities: {} });
  const { attached, state, ended, sendApp: send, runCspExfilTest, lastCspTest } = useRealtimeApp({
    onApp(payload) {
      const parsed = serverMessageSchema.safeParse(payload);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === "browser:state") setBrowser(message);
      else if (message.action !== "browser:move") {
        setActionError(message.ok ? "" : message.error ?? "Browser action failed.");
      }
    },
    onVideoFrame({ frame }) {
      try {
        const target = canvas.current;
        if (!target) return;
        if (target.width !== frame.width) target.width = frame.width;
        if (target.height !== frame.height) target.height = frame.height;
        target.getContext("2d", { alpha: false })?.drawImage(frame, 0, 0);
        if (!hasFrame.current) {
          hasFrame.current = true;
          setVideoReady(true);
        }
      } finally {
        frame.close();
      }
    },
  });
  const error = ended && `Connection ended: ${ended}.`;
  const connectionId = attached?.connectionId;
  useEffect(() => {
    if (state === "open") return;
    hasFrame.current = false;
    setVideoReady(false);
    setBrowser(undefined);
    setUrlDraft(undefined);
    setActionError("");
    const target = canvas.current;
    if (target) target.getContext("2d")?.clearRect(0, 0, target.width, target.height);
  }, [connectionId, state]);

  const active = state === "open" && !!browser;
  const interactive = active && (browser.engine === "chromium" || browser.engine === "fallback");
  const viewport = browser?.viewport ?? VIEWPORT;
  function command(payload: CommandInput) {
    send(payload);
  }

  function point(clientX: number, clientY: number) {
    const rect = canvas.current!.getBoundingClientRect();
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    return { x: clamp((clientX - rect.left) / rect.width), y: clamp((clientY - rect.top) / rect.height), space: "normalized" as const };
  }

  useEffect(() => {
    const target = viewportFocus.current;
    if (!target || !interactive || !videoReady) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1;
      const delta = (value: number) => Math.min(4000, Math.max(-4000, value * scale));
      send({
        type: "browser:scroll", ...point(event.clientX, event.clientY),
        deltaX: delta(event.deltaX), deltaY: delta(event.deltaY),
      });
    };
    target.addEventListener("wheel", onWheel, { passive: false });
    return () => target.removeEventListener("wheel", onWheel);
  }, [interactive, send, videoReady, viewport.height]);

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!interactive || !videoReady || event.button < 0 || event.button > 2) return;
    event.preventDefault();
    event.currentTarget.focus();
    command({
      type: "browser:click", ...point(event.clientX, event.clientY),
      button: event.button === 0 ? "left" : event.button === 1 ? "middle" : "right",
    });
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const now = performance.now();
    if (!interactive || !videoReady || now - lastMove.current < 45) return;
    lastMove.current = now;
    command({ type: "browser:move", ...point(event.clientX, event.clientY) });
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!interactive || event.nativeEvent.isComposing || ["Control", "Shift", "Meta", "Alt", "Dead"].includes(event.key)) return;
    if (event.key === "F6") {
      event.preventDefault();
      address.current?.focus();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") return;
    event.preventDefault();
    const modifiers = (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
    command({ type: "browser:key", key: event.key, code: event.code || undefined, modifiers });
  }

  async function testCsp() {
    setTestingCsp(true);
    try {
      await runCspExfilTest();
    } finally {
      setTestingCsp(false);
    }
  }

  const connection = state === "closed" ? "Disconnected" :
    state === "open" ? "Starting remote browser…" : "Waiting for host…";
  const issue = actionError || (active ? browser.error : "") || error || appError?.message;
  return (
    <main>
      <header className="toolbar">
        <nav aria-label="Browser history">
          <button type="button" title="Back" aria-label="Back" disabled={!interactive || !browser.canGoBack} onClick={() => command({ type: "browser:back" })}><ArrowLeft size={17} /></button>
          <button type="button" title="Forward" aria-label="Forward" disabled={!interactive || !browser.canGoForward} onClick={() => command({ type: "browser:forward" })}><ArrowRight size={17} /></button>
          <button type="button" title="Reload" aria-label="Reload" disabled={!interactive} onClick={() => command({ type: "browser:reload" })}><RotateCw size={15} /></button>
        </nav>
        <form className="address" onSubmit={(event) => {
          event.preventDefault();
          const target = (urlDraft ?? browser?.url ?? "").trim();
          if (!interactive || !target) return;
          const url = /^[a-z][a-z\d+.-]*:\/\//i.test(target) ? target : `https://${target}`;
          command({ type: "browser:navigate", url });
          setUrlDraft(undefined);
          address.current?.blur();
          viewportFocus.current?.focus();
        }}>
          <input ref={address} aria-label="Remote URL" autoComplete="off" spellCheck={false} value={urlDraft ?? browser?.url ?? ""} placeholder="Enter a URL" disabled={!interactive}
            onChange={(event) => setUrlDraft(event.target.value)} />
          <button type="submit" title="Go" aria-label="Go" disabled={!interactive}><CornerDownLeft size={15} /></button>
        </form>
        <div className="control" role="group" aria-label="Browser control">
          {controllers.map((controller) => <button key={controller} type="button" disabled={!active || browser.engine === "unavailable"}
            aria-pressed={browser?.controller === controller} onClick={() => command({ type: "browser:set_control", controller })}>{controller}</button>)}
        </div>
        <span className="engine" title={browser?.title}>
          {browser ? `${engineLabels[browser.engine]} · ${browser.fps} fps` : "WebRTC"}
        </span>
      </header>
      {active && browser.controller === "human" && <div className="handoff" role="status">
        <span>{browser.request ? <><strong>The agent asks:</strong> {browser.request}</> : "You have control. The agent waits."}</span>
        <button type="button" onClick={() => command({ type: "browser:set_control", controller: "shared" })}>Hand back</button>
      </div>}
      <div className="stage">
        <div className="viewport" ref={viewportFocus} tabIndex={interactive ? 0 : -1}
          aria-label="Remote browser viewport. F6 returns to the address bar." role="group"
          style={{ aspectRatio: `${viewport.width}/${viewport.height}` }}
          onPointerDown={pointerDown} onPointerMove={pointerMove} onKeyDown={keyDown}
          onContextMenu={(event) => event.preventDefault()}
          onPaste={(event) => {
            if (!interactive) return;
            event.preventDefault();
            const text = event.clipboardData.getData("text");
            if (text) command({ type: "browser:type", text: text.slice(0, 4096) });
          }}>
          <canvas ref={canvas} width={VIEWPORT.width} height={VIEWPORT.height} />
          {active && videoReady && <>
            <CursorOverlay cursor={browser.humanCursor} click={browser.humanClick} actor="human" viewport={viewport} />
            <CursorOverlay cursor={browser.agentCursor} click={browser.agentClick} actor="agent" viewport={viewport} />
          </>}
          {(!active || !videoReady) && <div className="connection" role="status">{issue || connection}</div>}
        </div>
      </div>
      {active && videoReady && issue && <div className="issue" role="status">{issue}</div>}
      <footer>
        <button type="button" disabled={testingCsp} onClick={() => void testCsp()}>
          Test CSP (<code>connect-src 'none'</code>) Exfil
        </button>
        {!testingCsp && lastCspTest && <span role="status" className={lastCspTest.blocked ? "blocked" : "issue"} title={lastCspTest.detail}>
          {lastCspTest.blocked ? "Direct fetch and WebSocket blocked" : "A direct connection succeeded"}
        </span>}
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<BrowserApp />);
