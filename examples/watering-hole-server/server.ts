import { readFile } from "node:fs/promises";
import { ChannelRegistry } from "@mcp-realtime/ext-channels/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listCameras, warmVideo } from "./src/feeds.js";
import {
  APP_NAME, APP_URI, cameraIdSchema, cameras, DEFAULT_CAMERA, TIME_ABBR, CHANNEL_ID, clientMessageSchema, serverMessageSchema,
} from "./src/protocol.js";
import { getTelemetry } from "./src/telemetry.js";
import { openCamera } from "./src/webrtc-camera.js";

const name = "watering-hole-server";
const appHtml = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

export const registry = new ChannelRegistry();
let shuttingDown = false;

export function stopOpeningChannels() {
  shuttingDown = true;
}

export function warmFeeds() {
  warmVideo();
  void getTelemetry();
}

registry.registerWebRTCChannel({
  id: CHANNEL_ID,
  title: APP_NAME,
  description: "Namibian wildlife video with Etosha weather, lighting, recent regional observations, and sighting controls.",
  transports: ["webrtc"],
  direction: "bidirectional",
  media: ["video", "data"],
  appUri: APP_URI,
  defaultParams: { cameraId: DEFAULT_CAMERA },
  clientMessageSchema: z.toJSONSchema(clientMessageSchema),
  serverMessageSchema: z.toJSONSchema(serverMessageSchema),
  modelHints: {
    frameRateFps: 1,
    samplePrompt: "Open the watering hole camera. Identify wildlife you can see and log a sighting when confident.",
  },
}, {
  onOpen: async (context) => {
    if (shuttingDown) throw new Error(`${name} is shutting down.`);
    const response = await openCamera(context, async () => {
      await registry.closeChannel(context.sessionId);
    });
    if (shuttingDown) {
      await response.onClose?.();
      throw new Error(`${name} is shutting down.`);
    }
    return response;
  },
});

function cameraList() {
  return listCameras().map((entry) => ({ ...entry, ...cameras[cameraIdSchema.parse(entry.id)] }));
}

function conditionsSummary(telemetry: Awaited<ReturnType<typeof getTelemetry>>) {
  const { localTime, weather } = telemetry;
  const conditions = weather ? `${weather.condition}, ${weather.temperatureC}°C` : "weather unavailable";
  return `${localTime} ${TIME_ABBR} · ${conditions}.`;
}

export function createServer() {
  const server = new McpServer({ name, version: "0.1.0" }, {
    extensions: [registry.createServerExtension()],
  });

  registerAppTool(server, "connect_watering_hole_cam", {
    title: `Connect to ${APP_NAME}`,
    description: "Get the WebRTC channel to open and the latest local conditions.",
    inputSchema: z.object({ cameraId: cameraIdSchema.default(DEFAULT_CAMERA) }),
    _meta: { ui: { resourceUri: APP_URI } },
  }, async ({ cameraId }) => {
    const telemetry = await getTelemetry();
    const camera = { id: cameraId, ...cameras[cameraId] };
    const params = { channelId: CHANNEL_ID, transport: "webrtc", params: { cameraId } };
    return {
      content: [{ type: "text", text: `Use channels/open for ${camera.name} (channel ${CHANNEL_ID}). ${conditionsSummary(telemetry)}` }],
      structuredContent: { ...params, camera, telemetry, open: { method: "channels/open", params } },
    };
  });

  server.registerTool("get_reserve_conditions", {
    title: "Get Etosha reserve conditions",
    description: "Get the CAT clock, Open-Meteo weather and lighting phase, and iNaturalist area sightings.",
    inputSchema: z.object({}),
  }, async () => {
    const telemetry = await getTelemetry();
    return {
      content: [{ type: "text", text: conditionsSummary(telemetry) }],
      structuredContent: { ...telemetry, cameras: cameraList() },
    };
  });

  server.registerTool("list_wildlife_cameras", {
    title: "List camera presets",
    description: "List the camera locations, archive footage, and available live source options.",
    inputSchema: z.object({}),
  }, async () => {
    const available = cameraList();
    return {
      content: [{ type: "text", text: available.map((camera) => `${camera.id} — ${camera.name} (${camera.location})`).join("\n") }],
      structuredContent: { cameras: available },
    };
  });

  registerAppResource(server, APP_NAME, APP_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(appHtml, "utf8") }],
  }));

  return server;
}
