/**
 * Runs the ISS server for ChatGPT: `pnpm chatgpt:iss`.
 *
 * With `--phone`, it also opens a public tunnel and lets the App read the feed through it, because
 * ChatGPT must reach the server and its Apps have no `realtime`. Set `DIRECT_VIEW_URL` to use your own tunnel.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openTunnel } from "./chatgpt-gateway/tunnel.js";

const port = process.env.PORT ?? "3114";
const phone = process.argv.includes("--phone");
const children: ChildProcess[] = [];

function stop(code = 0): never {
  for (const child of children) child.kill("SIGTERM");
  process.exit(code);
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());

const url = phone ? process.env.DIRECT_VIEW_URL?.replace(/\/+$/, "") ?? await openTunnel(port, (child) => children.push(child)).catch((error: Error) => {
  console.error(error.message);
  return stop(1);
}) : undefined;

// Not through pnpm, which would leave the server running when this stops.
const server = spawn(process.execPath, ["--import", "tsx", "main.ts"], {
  cwd: fileURLToPath(new URL("./nasa-video-server", import.meta.url)), stdio: "inherit",
  env: { ...process.env, PORT: port, ...(url && { DIRECT_VIEW_URL: url }) },
});
children.push(server);
server.on("exit", (code) => stop(code ?? 1));

console.log(url ? `
ISS feed for the ChatGPT app. Anyone with this address can use the server until you stop it.

  1. Add this MCP server to ChatGPT (developer mode):  ${url}/mcp
  2. In the ChatGPT app on your phone, ask it to connect the NASA video, and open the App in full screen.
  3. Start Voice in that chat, choose + > Share screen, and ask what it sees.
` : `
ISS feed for ChatGPT in Chrome.

  1. Load extensions/chatgpt-channels-polyfill in chrome://extensions, and refresh chatgpt.com.
  2. Open "MCP Channels" at the bottom right, and attach  http://localhost:${port}/mcp
  3. Start Voice, and ask what it sees.
`);
