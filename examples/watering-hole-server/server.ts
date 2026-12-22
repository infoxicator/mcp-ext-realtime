import { readFile } from "node:fs/promises";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listCameras, warmVideo } from "./src/feeds.js";
import {
  APP_NAME, APP_URI, cameraIdSchema, cameras, DEFAULT_CAMERA, TIME_ABBR, SOURCE_ID,
} from "./src/protocol.js";
import { getTelemetry } from "./src/telemetry.js";
import { openCamera } from "./src/webrtc-camera.js";

const name = "watering-hole-server";
const appHtml = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

export const registry = new RealtimeRegistry();

export function warmFeeds() {
  warmVideo();
  void getTelemetry();
}

const sessions = new Map<string, ReturnType<typeof openCamera>>();

registry.registerSource({
  id: SOURCE_ID,
  title: APP_NAME,
  description: "Namibian wildlife video with Etosha weather, lighting, recent regional observations, and sighting controls.",
  profiles: ["webrtc"],
  media: [{ kind: "video", direction: "server-to-host" }],
  data: ["app"], // TODO(realtime-media): publish observations too.
}, {
  async onPeer(connection, peer) {
    sessions.set(connection.connectionId, openCamera(connection, peer));
  },
  onConnect: ({ connectionId }) => sessions.get(connectionId)?.start(),
  onApp: ({ connectionId }, payload) => sessions.get(connectionId)?.receive(payload),
  async onClose({ connectionId }) {
    const session = sessions.get(connectionId);
    sessions.delete(connectionId);
    await session?.stop();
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
    description: "Get the WebRTC source to open and the latest local conditions.",
    inputSchema: z.object({ cameraId: cameraIdSchema.default(DEFAULT_CAMERA) }),
    _meta: { ui: { resourceUri: APP_URI } },
  }, async ({ cameraId }) => {
    const telemetry = await getTelemetry();
    const camera = { id: cameraId, ...cameras[cameraId] };
    const params = { sourceId: SOURCE_ID, profile: "webrtc", params: { cameraId } };
    return {
      content: [{ type: "text", text: `Use realtime/open for ${camera.name} (source ${SOURCE_ID}). ${conditionsSummary(telemetry)}` }],
      structuredContent: { ...params, camera, telemetry, open: { method: "realtime/open", params } },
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
