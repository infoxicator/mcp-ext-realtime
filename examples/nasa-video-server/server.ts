import { readFile } from "node:fs/promises";
import { ChannelRegistry } from "@mcp-realtime/ext-channels/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getTelemetry, offlineVideo, resolveFeed, warmFeeds } from "./src/nasa-feeds.js";
import {
  APP_URI, CHANNEL_ID, clientMessageSchema, DEFAULT_FEED, feedIdSchema, feedTitles, sceneStateSchema,
} from "./src/protocol.js";
import { openNasa } from "./src/webrtc-nasa.js";

const name = "nasa-video-server";
const appHtml = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

export { warmFeeds };
export const registry = new ChannelRegistry();
let shuttingDown = false;

export function stopOpeningChannels() {
  shuttingDown = true;
}

const descriptor = {
  id: CHANNEL_ID,
  title: "NASA live video and ISS telemetry",
  description: "NASA video with independent ISS orbital telemetry and bidirectional feed controls.",
  transports: ["webrtc"],
  direction: "bidirectional",
  media: ["video", "data"],
  appUri: APP_URI,
  defaultParams: { feedId: DEFAULT_FEED },
  clientMessageSchema: z.toJSONSchema(clientMessageSchema),
  serverMessageSchema: z.toJSONSchema(sceneStateSchema),
  modelHints: {
    frameRateFps: 1,
    samplePrompt: "Connect to the NASA ISS video feed, tell me what you see, and report where the ISS is right now.",
  },
} satisfies Parameters<ChannelRegistry["registerWebRTCChannel"]>[0];

registry.registerWebRTCChannel(descriptor, {
  onOpen: async (context) => {
    if (shuttingDown) throw new Error("NASA video server is shutting down.");
    const response = await openNasa(context, async () => {
      await registry.closeChannel(context.sessionId);
    });
    if (shuttingDown) {
      await response.onClose?.();
      throw new Error("NASA video server is shutting down.");
    }
    return response;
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
        text: `Open WebRTC channel "${CHANNEL_ID}" with feedId "${feedId}" for ${feedTitles[feedId]}. ${positionSummary(iss)}`,
      }],
      structuredContent: {
        feed: { id: feedId, name: feedTitles[feedId] },
        channelId: CHANNEL_ID,
        transport: "webrtc",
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
