import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Tldraw, type Editor } from "tldraw";
import "tldraw/tldraw.css";
import "./styles.css";
import type { CanvasEvent, Presence } from "./canvas-protocol.js";
import { assets, editorOptions, PeerCursors, user, withPresence } from "./editor-parts.js";
import { EditorSync } from "./editor-sync.js";

const MARGIN = 56;
const ZOOM_MS = 250;

/** Shows the whole drawing. Moves only when something is outside, or when everything could be much larger. */
function followDrawing(editor: Editor): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const follow = () => {
    timer = undefined;
    const drawing = editor.getCurrentPageBounds();
    if (!drawing) return;
    const { w, h } = editor.getViewportScreenBounds();
    const best = Math.min(1, (w - 2 * MARGIN) / Math.max(1, drawing.w), (h - 2 * MARGIN) / Math.max(1, drawing.h));
    if (editor.getViewportPageBounds().contains(drawing) && best < editor.getZoomLevel() * 1.5) return;
    editor.zoomToBounds(drawing, { inset: MARGIN, targetZoom: best, animation: { duration: ZOOM_MS } });
    schedule(ZOOM_MS + 50);
  };
  const schedule = (delay = 0) => { timer ??= setTimeout(follow, delay); };
  const stop = editor.store.listen(() => schedule(), { scope: "document" });
  return () => {
    stop();
    clearTimeout(timer);
  };
}

/** What the video shows: the drawing and everyone's pointers, without the editor's buttons. */
function CanvasVideoPage() {
  const [editor, setEditor] = useState<Editor>();
  const [presence, setPresence] = useState<Presence[]>([]);

  useEffect(() => {
    if (!editor) return;
    const sync = new EditorSync(editor);
    const stopFollowing = followDrawing(editor);
    // It connects again by itself, and then starts with a new snapshot.
    const events = new EventSource("events");
    events.onmessage = ({ data }) => {
      const event = JSON.parse(data) as CanvasEvent;
      if (event.type === "tldraw:snapshot") {
        sync.reset(event.records);
        setPresence(event.presence);
      } else if (event.type === "tldraw:patch") sync.receive(event, "");
      else if (event.type === "tldraw:presence") setPresence((current) => withPresence(current, event));
    };
    return () => {
      events.close();
      stopFollowing();
    };
  }, [editor]);

  return (
    <main>
      <section className="canvas">
        <Tldraw
          licenseKey={import.meta.env.VITE_TLDRAW_LICENSE_KEY}
          locale="en"
          hideUi
          user={user}
          assetUrls={assets}
          options={editorOptions}
          cameraOptions={{ zoomSteps: [0.01, 1] }}
          onMount={(instance) => {
            instance.updateInstanceState({ isReadonly: true });
            setEditor(instance);
          }}
        />
        {editor && <PeerCursors editor={editor} peers={presence} />}
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<CanvasVideoPage />);
