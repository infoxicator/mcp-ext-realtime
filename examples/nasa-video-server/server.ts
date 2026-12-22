import { readFile } from "node:fs/promises";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getTelemetry, offlineVideo, resolveFeed, warmFeeds } from "./src/nasa-feeds.js";
import {
  APP_URI, SOURCE_ID, DEFAULT_FEED, feedIdSchema, feedTitles,
} from "./src/protocol.js";
import { openNasa } from "./src/webrtc-nasa.js";

const name = "nasa-video-server";
const appHtml = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

export { warmFeeds };
export const registry = new RealtimeRegistry();

const sessions = new Map<string, Awaited<ReturnType<typeof openNasa>>>();

registry.registerSource({
  id: SOURCE_ID,
  title: "NASA live video and ISS telemetry",
  description: "NASA video with independent ISS orbital telemetry and bidirectional feed controls.",
  profiles: ["webrtc"],
  media: [{ kind: "video", direction: "server-to-host" }],
  data: ["app"], // TODO(realtime-media): publish observations too.
}, {
  async onPeer(connection, peer) {
    sessions.set(connection.connectionId, await openNasa(connection, peer));
  },
  onConnect: ({ connectionId }) => sessions.get(connectionId)?.start(),
  onApp: ({ connectionId }, payload) => sessions.get(connectionId)?.receive(payload),
  async onClose({ connectionId }) {
    const session = sessions.get(connectionId);
    sessions.delete(connectionId);
    await session?.stop();
  },
});

function positionSummary(iss: Awaited<ReturnType<typeof getTelemetry>>["iss"]) {
  if (!iss) return "ISS position unavailable.";
  return `ISS at ${iss.latitude.toFixed(2)}°, ${iss.longitude.toFixed(2)}°, ${iss.altitudeKm.toFixed(1)} km altitude, ${Math.round(iss.velocityKmh)} km/h (${iss.visibility}). Sampled ${new Date(iss.timestamp).toISOString()}.`;
}

export function createServer() {
  const server = new McpServer({ name, version: "0.1.0" }, {
    extensions: [registry.createServerExtension()],
  });

  registerAppTool(server, "connect_nasa_video", {
    title: "Connect NASA video",
    description: "Open a NASA video feed over WebRTC and get the latest ISS orbital position.",
    inputSchema: z.object({ feedId: feedIdSchema.default(DEFAULT_FEED) }),
    _meta: { ui: { resourceUri: APP_URI } },
  }, async ({ feedId }) => {
    const { iss, crew, crewSource } = await getTelemetry();
    return {
      content: [{
        type: "text",
        text: `Open WebRTC source "${SOURCE_ID}" with feedId "${feedId}" for ${feedTitles[feedId]}. ${positionSummary(iss)}`,
      }],
      structuredContent: {
        feed: { id: feedId, name: feedTitles[feedId], customConfigured: !!process.env.NASA_STREAM_URL },
        sourceId: SOURCE_ID,
        profile: "webrtc",
        params: { feedId },
        iss, crew, crewSource,
      },
    };
  });

  server.registerTool("list_nasa_feeds", {
    title: "List NASA video feeds",
    description: "List the live or recorded video sources available for each feed.",
    inputSchema: z.object({}),
  }, async () => {
    const feeds = await Promise.all(feedIdSchema.options.map(async (id) => {
      const resolved = await resolveFeed(id);
      const sources = resolved.map(({ source, videoTitle, nasaAssetId, url, privateUrl }) => ({
        source, videoTitle, nasaAssetId,
        url: privateUrl ? null : url,
      }));
      return { id, name: feedTitles[id], sources: sources.length ? sources : [{ ...offlineVideo, url: null }] };
    }));
    return {
      content: [{ type: "text", text: feeds.map(({ name, sources }) =>
        `${name}: ${sources.map(({ videoTitle }) => videoTitle).join(", ")}`,
      ).join("\n") }],
      structuredContent: { feeds },
    };
  });

  server.registerTool("get_iss_telemetry", {
    title: "Get ISS telemetry",
    description: "Get the latest ISS orbital position, underlying country and timezone, and public crew manifest.",
    inputSchema: z.object({}),
  }, async () => {
    const telemetry = await getTelemetry(true);
    const { iss, crew, crewSource } = telemetry;
    return {
      content: [{ type: "text", text: [
        positionSummary(iss),
        `Ground track: ${iss?.countryCode ?? "country unavailable"} · ${iss?.timezoneId ?? "timezone unavailable"}.`,
        crew.length
          ? `Crew (${crewSource === "launch-library" ? "active expedition" : "Open Notify, unverified"}): ${crew.join(", ")}.`
          : "ISS crew manifest unavailable.",
      ].join("\n") }],
      structuredContent: telemetry,
    };
  });

  registerAppResource(server, "NASA Mission Control", APP_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(appHtml, "utf8") }],
  }));

  return server;
}
