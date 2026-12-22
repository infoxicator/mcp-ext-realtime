import { readFile } from "node:fs/promises";
import { RealtimeRegistry, withRealtimeReference } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { APP_URI, cameraIdSchema, DEFAULT_CAMERA, describeCamera, directionSchema, sourceIdOf } from "./src/camera.js";
import { Camera, type ActionResult } from "./src/camera-device.js";
import { captureStill, readCameraSource } from "./src/camera-video.js";
import { openCamera } from "./src/webrtc-camera.js";

const name = "security-cam-server";
const source = readCameraSource(process.env.SOURCE ?? "sim");
const appHtml = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

const devices = new Map(cameraIdSchema.options.map((id) => [id, new Camera(id, source.kind)]));
const cameraParams = z.object({ cameraId: cameraIdSchema.default(DEFAULT_CAMERA) });

export const registry = new RealtimeRegistry();
const sessions = new Map<string, ReturnType<typeof openCamera>>();

for (const [cameraId, camera] of devices) {
  const id = sourceIdOf(cameraId);
  registry.registerSource({
    id,
    title: `Security camera: ${camera.state.cameraName}`,
    description: "Continuous camera video. The user can aim the camera from the view, and the model with tools.",
    profiles: ["webrtc"],
    media: [{ kind: "video", direction: "server-to-host" }],
    data: ["observations", "app"],
    stateResource: `security-cam://${cameraId}/state`,
  }, {
    describeState: () => [{ type: "text", text: camera.describe() }],
    onPeer(connection, peer) {
      sessions.set(connection.connectionId, openCamera(connection, peer, camera, source));
    },
    onConnect: ({ connectionId }) => sessions.get(connectionId)?.start(),
    onApp: ({ connectionId }, payload) => sessions.get(connectionId)?.receive(payload),
    async onClose({ connectionId }) {
      const session = sessions.get(connectionId);
      sessions.delete(connectionId);
      await session?.stop();
    },
  });
  camera.onChange(() => registry.stateChanged(id));
}

export function createServer() {
  const server = new McpServer({ name, version: "0.1.0" }, {
    extensions: [registry.createServerExtension()],
  });

  registerAppTool(server, "connect_camera_feed", {
    title: "Connect camera feed",
    description: "Open a camera's live feed, so that you can watch it. Without live access, use get_camera_snapshot.",
    inputSchema: cameraParams,
    _meta: { ui: { resourceUri: APP_URI } },
  }, async ({ cameraId }) => withRealtimeReference<CallToolResult>({
    content: [{
      type: "text",
      text: `${devices.get(cameraId)!.describe()}\nget_camera_snapshot returns a picture from it, and move_camera aims it.`,
    }],
    structuredContent: { camera: describeCamera(cameraId, source.kind) },
  }, { sourceId: sourceIdOf(cameraId) }));

  server.registerTool("list_cameras", {
    title: "List cameras",
    description: "List available security camera feeds.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => {
    const cameras = cameraIdSchema.options.map((id) => describeCamera(id, source.kind));
    return {
      content: [{ type: "text", text: cameras.map(({ id, name }) => `${name} (${id})`).join("\n") }],
      structuredContent: { cameras },
    };
  });

  server.registerTool("get_camera_snapshot", {
    title: "Get camera snapshot",
    description: "Get one current picture from a camera, and where it points. It shows a single moment, not what happens between calls.",
    inputSchema: cameraParams,
    annotations: { readOnlyHint: true },
  }, async ({ cameraId }) => {
    const camera = devices.get(cameraId)!;
    const picture = await captureStill(source, camera.frame);
    return {
      content: [
        { type: "text", text: camera.describe() },
        { type: "image", data: picture.toString("base64"), mimeType: "image/jpeg" },
      ],
    };
  });

  const result = ({ ok, message }: ActionResult) => ({ isError: !ok, content: [{ type: "text" as const, text: message }] });

  server.registerTool("move_camera", {
    title: "Move camera",
    description: "Pan, tilt or zoom a camera by one step, or reset it. The result says whether it moved and where it points now.",
    inputSchema: cameraParams.extend({ direction: directionSchema }),
  }, async ({ cameraId, direction }) => result(devices.get(cameraId)!.move(direction, "model")));

  server.registerTool("set_camera_spotlight", {
    title: "Set camera spotlight",
    description: "Turn a camera's spotlight on or off.",
    inputSchema: cameraParams.extend({ enabled: z.boolean() }),
  }, async ({ cameraId, enabled }) => result(devices.get(cameraId)!.setSpotlight(enabled, "model")));

  server.registerTool("flag_camera_event", {
    title: "Flag camera event",
    description: "Add a note about something you saw to the camera's log, where the user can see it.",
    inputSchema: cameraParams.extend({ note: z.string().trim().min(1).max(300) }),
  }, async ({ cameraId, note }) => result(devices.get(cameraId)!.flag(note, "model")));

  registerAppResource(server, "Security camera", APP_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(appHtml, "utf8") }],
  }));

  return server;
}
