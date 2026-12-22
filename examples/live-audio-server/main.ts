import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createAudioServer, name } from "./server.js";
import { transcriberFromEnv } from "./src/transcriber.js";

const { registry, createServer, close } = createAudioServer({ transcribe: transcriberFromEnv() });

await startRealtimeMcpServer({
  name,
  port: Number(process.env.PORT ?? 3111),
  // Without authentication, everyone who can reach it is one caller and could read what another's microphone picked up.
  host: process.env.LIVE_AUDIO_HOST || "127.0.0.1",
  registry,
  createMcpServer: createServer,
  onShutdown: close,
});
