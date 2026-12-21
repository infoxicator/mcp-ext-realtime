import { readFile } from "node:fs/promises";
import { ChannelRegistry } from "@mcp-realtime/ext-channels/server";
import { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  APP_URI, CHANNEL_ID, PLAYGROUND_PATH, browserUrlSchema, clientMessageSchema, serverMessageSchema,
} from "./src/protocol.js";
import type { BrowserSession } from "./src/session.js";
import { openBrowserWebRtc } from "./src/webrtc.js";

export const name = "browser-kvm-server";
export const registry = new ChannelRegistry();
const sessions = new Map<string, BrowserSession>();
const appHtml = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);
export const port = Number(process.env.PORT ?? 3108);
const startUrl = `http://127.0.0.1:${port}${PLAYGROUND_PATH}`;
let shuttingDown = false;

export function stopOpeningChannels() {
  shuttingDown = true;
}

registry.registerWebRTCChannel({
  id: CHANNEL_ID,
  title: "Live remote browser",
  description: "Interact with a remote browser over WebRTC video and hand control between a human and an agent.",
  transports: ["webrtc"],
  direction: "bidirectional",
  media: ["video", "data"],
  appUri: APP_URI,
  clientMessageSchema: z.toJSONSchema(clientMessageSchema, { io: "input" }),
  serverMessageSchema: z.toJSONSchema(serverMessageSchema),
  modelHints: {
    frameRateFps: 2,
    samplePrompt: "Open the live remote browser. Tell me which room I can book for four people, then wait while I enter my name.",
  },
}, {
  async onOpen(context) {
    if (shuttingDown) throw new Error("Browser server is shutting down.");
    const response = await openBrowserWebRtc(context, startUrl, () => registry.closeChannel(context.sessionId));
    if (shuttingDown) {
      await response.onClose?.();
      throw new Error("Browser server is shutting down.");
    }
    sessions.set(context.sessionId, response.browser);
    return {
      ...response,
      onClose: async () => {
        sessions.delete(context.sessionId);
        await response.onClose?.();
      },
    };
  },
});

function requireSession(id: string) {
  const session = sessions.get(id);
  if (!session) throw new Error("Open browser-kvm and provide its active channel sessionId.");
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
    content: [{ type: "text", text: `Open the ${CHANNEL_ID} WebRTC channel. Use its sessionId with browser_get_state and browser_navigate.` }],
    structuredContent: { channelId: CHANNEL_ID, transport: "webrtc", startUrl },
  }));

  const sessionId = z.string().min(1).max(128).describe("Active browser-kvm channel sessionId returned by channels/open.");
  server.registerTool("browser_get_state", {
    title: "Inspect remote browser",
    description: "Read live URL, title, controller, recent human and agent pointer activity, and accessibility landmarks. Controls in view include their center in viewport pixels.",
    inputSchema: z.object({ sessionId }),
    annotations: { readOnlyHint: true },
  }, async ({ sessionId }) => {
    const state = await requireSession(sessionId).inspect();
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
    inputSchema: z.object({ sessionId, url: browserUrlSchema }),
  }, async ({ sessionId, url }) => {
    const receipt = await requireSession(sessionId).submit({ type: "browser:navigate", actor: "agent", url });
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
