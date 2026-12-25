import { useRealtimeApp } from "@mcp-realtime/ext-realtime/react";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import { getAssetUrlsByImport } from "@tldraw/assets/imports.vite";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  atom, createTLCurrentUser, defaultHandleExternalTldrawContent, Tldraw, useValue,
  type Editor, type TLUiOverrides, type TLUserPreferences,
} from "tldraw";
import "tldraw/tldraw.css";
import "./styles.css";
import { SOURCE_ID, isDrawingShape, type CanvasEvent, type ClientMessage, type Presence } from "./canvas-protocol.js";
import { EditorSync, toRecordEdits } from "./editor-sync.js";

// The SDK's merged sprite uses SVG fragments and :target inside CSS masks.
// Each standalone SVG is base64 encoded for the SDK's unquoted CSS url().
const iconFiles = import.meta.glob<string>([
  "../node_modules/@tldraw/assets/icons/icon/*.svg",
  "!../node_modules/@tldraw/assets/icons/icon/0_merged.svg",
], { eager: true, import: "default", query: "?raw" });
const textEncoder = new TextEncoder();
const assets = {
  ...getAssetUrlsByImport(),
  icons: Object.fromEntries(Object.entries(iconFiles).map(([path, svg]) => [
    path.slice(path.lastIndexOf("/") + 1, -4),
    `data:image/svg+xml;base64,${btoa(String.fromCharCode(...textEncoder.encode(svg)))}`,
  ])),
};
const editorOptions = { maxPages: 1 };
const mediaTypes: string[] = [];
const embedDefinitions: [] = [];
// Both the loading screen and the editor UI must use the built-in catalog.
// The SDK loads other locales via fetch(), including inlined data URLs.
const preferences = atom<TLUserPreferences>("canvas preferences", {
  id: crypto.randomUUID(), locale: "en", colorScheme: "dark",
});
const user = createTLCurrentUser({
  userPreferences: preferences,
  setUserPreferences: (next) => preferences.set({ ...next, locale: "en" }),
});
const overrides: TLUiOverrides = {
  actions(_editor, actions) {
    delete actions["insert-media"];
    delete actions["insert-embed"];
    delete actions["edit-link"];
    return actions;
  },
  tools(_editor, tools) {
    delete tools.asset;
    return tools;
  },
};

function LiveCanvas() {
  const { error: appError } = useApp({
    appInfo: { name: "Live tldraw canvas", version: "0.1.0" },
    capabilities: {},
    autoResize: false,
  });
  const [editor, setEditor] = useState<Editor>();
  const [syncedSession, setSyncedSession] = useState<string>();
  const [presence, setPresence] = useState<Presence[]>([]);
  const [notice, setNotice] = useState("");
  const [roundTrip, setRoundTrip] = useState<number>();
  const [testingCsp, setTestingCsp] = useState(false);
  const sync = useRef<EditorSync | undefined>(undefined);
  const hasSnapshot = useRef(false);
  const cursor = useRef<Presence["cursor"]>(null);
  const publishPresence = useRef<(() => void) | undefined>(undefined);

  const { attached, state, ended, sendApp: send, lastCspTest, runCspExfilTest } = useRealtimeApp({
    onApp(payload) {
      if (!sync.current || !attached || !payload || typeof payload !== "object") return;
      const event = payload as CanvasEvent;
      switch (event.type) {
        case "tldraw:snapshot":
          sync.current.reset(event.records);
          setPresence(event.presence);
          hasSnapshot.current = true;
          setSyncedSession(attached.connectionId);
          break;
        case "tldraw:patch": {
          if (!hasSnapshot.current) return;
          const rtt = sync.current.receive(event, attached.connectionId);
          if (rtt !== undefined) setRoundTrip(rtt);
          if (event.actor === "agent" && (event.removes.length || event.upserts.length)) {
            setNotice(`Agent edited the canvas · rev ${event.revision}`);
          }
          break;
        }
        case "tldraw:presence":
          setPresence((current) => [
            ...current.filter((p) => p.connectionId !== event.connectionId || p.actor !== event.actor),
            ...(event.cursor || event.selectedIds.length ? [event] : []),
          ]);
          break;
        case "tldraw:error":
          sync.current.receive(event, attached.connectionId);
          setNotice(event.message);
          break;
      }
    },
  });
  const error = ended && `Connection ended: ${ended}.`;
  const connectionId = state === "open" && attached?.sourceId === SOURCE_ID ? attached.connectionId : undefined;
  const live = Boolean(connectionId && connectionId === syncedSession);

  useEffect(() => {
    if (!editor || !connectionId) return;
    const connection = new EditorSync(editor);
    sync.current = connection;
    let frame: number | undefined;
    let lastPresence = "";
    const schedulePresence = () => {
      if (frame !== undefined || !hasSnapshot.current) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const message = {
          type: "tldraw:presence", cursor: cursor.current, selectedIds: [...editor.getSelectedShapeIds()],
        } satisfies ClientMessage;
        const serialized = JSON.stringify(message);
        if (serialized !== lastPresence) {
          lastPresence = serialized;
          send(message);
        }
      });
    };
    publishPresence.current = schedulePresence;
    const stopDocument = editor.store.listen(({ changes }) => {
      if (!hasSnapshot.current) return;
      const edits = toRecordEdits(changes);
      if (!edits.length) return;
      const changeId = crypto.randomUUID();
      connection.enqueue(changeId, edits);
      send({ type: "tldraw:diff", changeId, edits } satisfies ClientMessage);
    }, { scope: "document", source: "user" });
    const stopSession = editor.store.listen(schedulePresence, { scope: "session" });
    // The iframe can mount after the Host received its initial snapshot.
    send({ type: "tldraw:sync" } satisfies ClientMessage);

    return () => {
      hasSnapshot.current = false;
      sync.current = undefined;
      publishPresence.current = undefined;
      cursor.current = null;
      if (frame !== undefined) cancelAnimationFrame(frame);
      stopDocument();
      stopSession();
      setSyncedSession(undefined);
      setPresence([]);
      setRoundTrip(undefined);
      setNotice("");
    };
  }, [editor, send, connectionId]);

  useEffect(() => {
    editor?.updateInstanceState({ isReadonly: !live });
  }, [editor, live]);

  function moveCursor(event: PointerEvent): void {
    if (!editor || !live || !event.isPrimary) return;
    const { x, y } = editor.screenToPage({ x: event.clientX, y: event.clientY });
    cursor.current = { x, y };
    publishPresence.current?.();
  }

  const connection = live ? "Live" : state === "closed" ? "Disconnected"
    : connectionId ? "Syncing canvas" : "Waiting for host";

  return (
    <main>
      <header className="toolbar">
        <h1>Live tldraw canvas</h1>
        <span className={live ? "connection live" : "connection"} role="status" title={error ?? appError?.message}>
          {connection}{live && roundTrip !== undefined ? ` · ${roundTrip.toFixed(1)} ms RTT` : ""}
        </span>
        <span className="notice" role="status">{notice}</span>
        <button type="button" disabled={testingCsp} onClick={async () => {
          setTestingCsp(true);
          try {
            await runCspExfilTest();
          } finally {
            setTestingCsp(false);
          }
        }}>
          {testingCsp ? "Testing…" : "Test the sandbox"}
        </button>
        {lastCspTest && <span className={lastCspTest.blocked ? "proof passed" : "proof failed"} role="status" title={lastCspTest.detail}>
          {lastCspTest.blocked ? "CSP verified" : "CSP test failed"}
        </span>}
      </header>
      <section
        className="canvas"
        aria-label="Drawing editor"
        onPointerMoveCapture={moveCursor}
        onPointerLeave={() => {
          cursor.current = null;
          publishPresence.current?.();
        }}
      >
        <Tldraw
          locale="en"
          user={user}
          assetUrls={assets}
          options={editorOptions}
          overrides={overrides}
          embeds={embedDefinitions}
          acceptedImageMimeTypes={mediaTypes}
          acceptedVideoMimeTypes={mediaTypes}
          onMount={(instance) => {
            instance.updateInstanceState({ isReadonly: true });
            instance.registerExternalContentHandler("url", async ({ url, point }) =>
              instance.putExternalContent({ type: "text", text: url, point }),
            );
            for (const type of ["embed", "excalidraw", "file-replace", "files", "svg-text"] as const) {
              instance.registerExternalContentHandler(type, null);
            }
            instance.registerExternalContentHandler("tldraw", async (input) => {
              if (!input.content.assets.length && input.content.shapes.every(isDrawingShape)) {
                await defaultHandleExternalTldrawContent(instance, input);
              }
            });
            setEditor(instance);
          }}
        />
        {editor && live && <PeerCursors editor={editor} peers={presence} ownSessionId={connectionId} />}
      </section>
    </main>
  );
}

function PeerCursors({ editor, peers, ownSessionId }: { editor: Editor; peers: Presence[]; ownSessionId?: string }) {
  const cursors = useValue("peer cursors", () => {
    const bounds = editor.getViewportScreenBounds();
    const maxX = Math.max(24, bounds.w - 96);
    const maxY = Math.max(24, bounds.h - 42);
    return peers.flatMap((peer) => {
      if (!peer.cursor || (peer.actor !== "agent" && peer.connectionId === ownSessionId)) return [];
      const raw = editor.pageToViewport(peer.cursor);
      const offscreen = raw.x < 8 || raw.y < 8 || raw.x > bounds.w - 8 || raw.y > bounds.h - 8;
      const point = offscreen
        ? { x: Math.min(maxX, Math.max(12, raw.x)), y: Math.min(maxY, Math.max(12, raw.y)) }
        : raw;
      return [{ ...peer, point, offscreen }];
    });
  }, [editor, peers, ownSessionId]);
  return cursors.map(({ actor, connectionId, point, offscreen }) => (
    <div
      key={`${actor}:${connectionId}`}
      className={`peer-cursor ${actor}${offscreen ? " offscreen" : ""}`}
      style={{ left: point.x, top: point.y }}
    >
      <span>{actor === "agent" ? (offscreen ? "Agent ↗" : "Agent") : (offscreen ? "Collaborator ↗" : "Collaborator")}</span>
    </div>
  ));
}

createRoot(document.getElementById("root")!).render(<LiveCanvas />);
