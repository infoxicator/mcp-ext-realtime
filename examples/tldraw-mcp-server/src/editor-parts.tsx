import { getAssetUrlsByImport } from "@tldraw/assets/imports.vite";
import { atom, createTLCurrentUser, useValue, type Editor, type TLUserPreferences } from "tldraw";
import type { Presence } from "./canvas-protocol.js";

// The SDK's merged sprite uses SVG fragments and :target inside CSS masks.
// Each standalone SVG is base64 encoded for the SDK's unquoted CSS url().
const iconFiles = import.meta.glob<string>([
  "../node_modules/@tldraw/assets/icons/icon/*.svg",
  "!../node_modules/@tldraw/assets/icons/icon/0_merged.svg",
], { eager: true, import: "default", query: "?raw" });
const textEncoder = new TextEncoder();
export const assets = {
  ...getAssetUrlsByImport(),
  icons: Object.fromEntries(Object.entries(iconFiles).map(([path, svg]) => [
    path.slice(path.lastIndexOf("/") + 1, -4),
    `data:image/svg+xml;base64,${btoa(String.fromCharCode(...textEncoder.encode(svg)))}`,
  ])),
};
export const editorOptions = { maxPages: 1 };

// Both the loading screen and the editor UI must use the built-in catalog.
// The SDK loads other locales via fetch(), including inlined data URLs.
const preferences = atom<TLUserPreferences>("canvas preferences", {
  id: crypto.randomUUID(), locale: "en", colorScheme: "dark",
});
export const user = createTLCurrentUser({
  userPreferences: preferences,
  setUserPreferences: (next) => preferences.set({ ...next, locale: "en" }),
});

export function withPresence(current: Presence[], { actor, connectionId, cursor, selectedIds }: Presence): Presence[] {
  return [
    ...current.filter((peer) => peer.connectionId !== connectionId || peer.actor !== actor),
    ...(cursor || selectedIds.length ? [{ actor, connectionId, cursor, selectedIds }] : []),
  ];
}

export function PeerCursors({ editor, peers, ownSessionId }: { editor: Editor; peers: Presence[]; ownSessionId?: string }) {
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
