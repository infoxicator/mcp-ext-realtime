import { readFile } from "node:fs/promises";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  APP_URI, SOURCE_ID, PLAYGROUND_PATH, browserUrlSchema,
} from "./src/protocol.js";
import type { BrowserSession } from "./src/session.js";
import { openBrowser } from "./src/webrtc.js";

export const name = "browser-kvm-server";
export const registry = new RealtimeRegistry();
const sessions = new Map<string, BrowserSession>();
const appHtml = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);
export const port = Number(process.env.PORT ?? 3108);
const startUrl = `http://127.0.0.1:${port}${PLAYGROUND_PATH}`;

registry.registerSource({
  id: SOURCE_ID,
  title: "Live remote browser",
  description: "Interact with a remote browser over WebRTC video and hand control between a human and an agent.",
  profiles: ["webrtc"],
  media: [{ kind: "video", direction: "server-to-host" }],
  data: ["app"], // TODO(realtime-media): publish observations too.
}, {
  async onPeer(connection, peer) {
    sessions.set(connection.connectionId, openBrowser(connection, peer, startUrl));
  },
  onConnect: ({ connectionId }) => sessions.get(connectionId)?.start(),
  onApp: ({ connectionId }, payload) => sessions.get(connectionId)?.receive(payload),
  async onClose({ connectionId }) {
    const session = sessions.get(connectionId);
    sessions.delete(connectionId);
    await session?.stop();
  },
});

function requireSession(id: string) {
  const session = sessions.get(id);
  if (!session) throw new Error("Open browser-kvm and provide its active source connectionId.");
  return session;
}

export function createServer() {
  const server = new McpServer({ name, version: "0.1.0" }, { extensions: [registry.createServerExtension()] });
  registerAppTool(server, "open_browser_kvm", {
    title: "Open live remote browser",
    description: "Open the WebRTC browser feed and its offline room booking playground.",
    inputSchema: z.object({}),
    _meta: { ui: { resourceUri: APP_URI } },
  }, async () => ({
    content: [{ type: "text", text: `Open the ${SOURCE_ID} WebRTC source. Use its connectionId with browser_get_state and browser_navigate.` }],
    structuredContent: { sourceId: SOURCE_ID, profile: "webrtc", startUrl },
  }));

  const connectionId = z.string().min(1).max(128).describe("Active browser-kvm source connectionId returned by realtime/open.");
  server.registerTool("browser_get_state", {
    title: "Inspect remote browser",
    description: "Read live URL, title, controller, recent human and agent pointer activity, and accessibility landmarks. Controls in view include their center in viewport pixels.",
    inputSchema: z.object({ connectionId }),
    annotations: { readOnlyHint: true },
  }, async ({ connectionId }) => {
    const state = await requireSession(connectionId).inspect();
    const controls = state.landmarks.map(({ role, name, x, y }) =>
      `${role}${name ? `: ${name}` : ""}${x === undefined ? "" : ` at ${x}, ${y}`}`);
    return {
      content: [{ type: "text", text: [`${state.title || "Remote browser"} (${state.url}), control: ${state.controller}.`, ...controls].join("\n") }],
      structuredContent: state,
    };
  });

  server.registerTool("browser_navigate", {
    title: "Navigate remote browser",
    description: "Navigate an active browser-kvm session to an HTTP or HTTPS URL with agent control.",
    inputSchema: z.object({ connectionId, url: browserUrlSchema }),
  }, async ({ connectionId, url }) => {
    const receipt = await requireSession(connectionId).submit({ type: "browser:navigate", actor: "agent", url });
    return {
      isError: !receipt.ok,
      content: [{ type: "text", text: receipt.error ?? `Navigation accepted for ${url}.` }],
      structuredContent: receipt,
    };
  });

  registerAppResource(server, "Live remote browser", APP_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{
      uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(appHtml, "utf8"),
      _meta: { ui: { csp: { connectDomains: [] } } },
    }],
  }));
  return server;
}
