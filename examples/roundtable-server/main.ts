import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { createRoundtableServer, SERVER_NAME } from "./server.js";
import { textModelFromEnvironment } from "./src/demo-agents.js";
import { MacSpeechToText } from "./src/speech-to-text.js";

const port = Number(process.env.PORT ?? 3112);
const speechToText = process.env.SPEECH_TO_TEXT === "off" ? undefined : new MacSpeechToText();
void speechToText?.prepare().then(({ problem }) => {
  console.log(problem ? `[${SERVER_NAME}] Speech is not written down: ${problem}` : `[${SERVER_NAME}] Speech is written down on this computer.`);
});
const { registry, createServer, close } = createRoundtableServer({
  url: () => `http://localhost:${port}/mcp`,
  speechToText,
  textModel: textModelFromEnvironment(),
  ...(process.env.WAKE_MS && { wakeMs: Number(process.env.WAKE_MS) }),
});

await startRealtimeMcpServer({
  name: SERVER_NAME,
  port,
  // A tool starts programs on this computer, so the server accepts no connections from others.
  host: "localhost",
  registry,
  createMcpServer: createServer,
  onShutdown: close,
});
