import { canStreamPages } from "@mcp-realtime/browser-kvm-server/page-video";
import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createCanvasServer, SERVER_NAME } from "./server.js";

const video = await canStreamPages();
if (!video) console.error(`[${SERVER_NAME}] No video of the canvas: it needs Chrome or Chromium, and FFmpeg.`);
const { registry, createServer, close } = createCanvasServer({ canvasUrl: process.env.TLDRAW_CANVAS_URL, video });
await startRealtimeMcpServer({
  name: SERVER_NAME,
  port: Number(process.env.PORT ?? 3107),
  registry,
  createMcpServer: createServer,
  onShutdown: close,
});
