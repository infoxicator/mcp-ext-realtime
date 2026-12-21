import { readFile } from "node:fs/promises";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  APP_URI,
  cameraClientMessageSchema,
  cameraIdSchema,
  cameraServerMessageSchema,
  SOURCE_ID,
  DEFAULT_CAMERA,
  describeCamera,
} from "./src/camera.js";
import { readCameraSource } from "./src/camera-video.js";
import { openCamera } from "./src/webrtc-camera.js";

const name = "security-cam-server";
const source = readCameraSource(process.env.SOURCE ?? "sim");
const appHtml = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

export const registry = new RealtimeRegistry();

registry.registerWebRTCSource({
  id: SOURCE_ID,
  title: "Security camera feed",
  description: "Live camera video with bidirectional scene updates and camera controls.",
  transports: ["webrtc"],
  direction: "bidirectional",
  media: ["video", "data"],
  appUri: APP_URI,
  defaultParams: { cameraId: DEFAULT_CAMERA },
  clientMessageSchema: cameraClientMessageSchema,
  serverMessageSchema: cameraServerMessageSchema,
  modelHints: {
    frameRateFps: 1,
    samplePrompt: "Connect to my security cam feed and tell me what you see.",
  },
}, {
  onOpen: (context) => openCamera(context, source, async () => {
    await registry.closeConnection(context.connectionId);
  }),
});

export function createServer() {
  const server = new McpServer({ name, version: "0.1.0" }, {
    extensions: [registry.createServerExtension()],
  });

  registerAppTool(server, "connect_camera_feed", {
    title: "Connect camera feed",
    description: "Select a camera and open its live WebRTC feed.",
    inputSchema: z.object({ cameraId: cameraIdSchema.default(DEFAULT_CAMERA) }),
    _meta: { ui: { resourceUri: APP_URI } },
  }, async ({ cameraId }) => {
    const camera = describeCamera(cameraId, source.kind);
    return {
      content: [{
        type: "text",
        text: `Open WebRTC source "${SOURCE_ID}" with cameraId "${cameraId}" to view ${camera.name}.`,
      }],
      structuredContent: {
        camera,
        sourceId: SOURCE_ID,
        transport: "webrtc",
        params: { cameraId },
      },
    };
  });

  server.registerTool("list_cameras", {
    title: "List cameras",
    description: "List available security camera feeds.",
    inputSchema: z.object({}),
  }, async () => {
    const cameras = cameraIdSchema.options.map((id) => describeCamera(id, source.kind));
    return {
      content: [{ type: "text", text: cameras.map(({ id, name }) => `${name} (${id})`).join("\n") }],
      structuredContent: { cameras },
    };
  });

  registerAppResource(server, "Security camera", APP_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(appHtml, "utf8") }],
  }));

  return server;
}
