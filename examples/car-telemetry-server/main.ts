import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createCarServer, SERVER_NAME } from "./server.js";
import { readCarCameraSource } from "./src/car-video.js";

/** `OBD_LINK=tcp://192.168.0.10:35000` or `OBD_LINK=/dev/cu.OBDII` reads a real car. Without it, the car is simulated. */
/** `CAMERA_SOURCE=sim|webcam|screen|rtsp://...` selects the live video feed (default: `sim`). */
const { registry, createServer, close } = createCarServer({
  link: process.env.OBD_LINK?.trim() || undefined,
  camera: readCarCameraSource(process.env.CAMERA_SOURCE?.trim() || "sim"),
});

await startRealtimeMcpServer({
  name: SERVER_NAME,
  port: Number(process.env.PORT ?? 3113),
  // Where and how someone drives is private, so only this computer can connect.
  host: "localhost",
  registry,
  createMcpServer: createServer,
  onShutdown: close,
});
