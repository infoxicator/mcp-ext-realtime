/**
 * Runs the ISS server for ChatGPT: `pnpm chatgpt:iss`.
 *
 * With `--phone`, it also opens a public tunnel and lets the App read the feed through it, because
 * ChatGPT must reach the server and its Apps have no `realtime`. Set `DIRECT_VIEW_URL` to use your own tunnel.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

const port = process.env.PORT ?? "3114";
const phone = process.argv.includes("--phone");
const children: ChildProcess[] = [];

function stop(code = 0): never {
  for (const child of children) child.kill("SIGTERM");
  process.exit(code);
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());

const installed = (command: string) => !spawnSync(command, ["--version"], { stdio: "ignore" }).error;

function openTunnel(): Promise<string> {
  const [command, args, address] = installed("cloudflared")
    ? ["cloudflared", ["tunnel", "--url", `http://localhost:${port}`], /https:\/\/[a-z0-9-]+\.trycloudflare\.com/] as const
    : ["ngrok", ["http", port, "--log", "stdout", "--log-format", "logfmt"], /(?<=\burl=)https:\/\/\S+/] as const;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let output = "";
    const read = (chunk: Buffer) => {
      output = (output + chunk).slice(-8_000);
      const url = output.match(address)?.[0];
      if (url) resolve(url);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", () => reject(new Error("Install cloudflared or ngrok, or set DIRECT_VIEW_URL to your own tunnel.")));
    child.on("exit", () => reject(new Error(`${command} stopped:\n${output.trim()}`)));
    setTimeout(() => reject(new Error(`${command} gave no address:\n${output.trim()}`)), 20_000).unref();
  });
}

const url = phone ? process.env.DIRECT_VIEW_URL?.replace(/\/+$/, "") ?? await openTunnel().catch((error: Error) => {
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
