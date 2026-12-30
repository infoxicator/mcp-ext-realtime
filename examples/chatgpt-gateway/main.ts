/**
 * Runs the demos for ChatGPT: `pnpm chatgpt`, or `pnpm chatgpt car-telemetry live-ops` for some of them.
 *
 *   --local         no tunnel. The extension works, but ChatGPT cannot call the tools
 *   --computer-sound   the extension can also hear the apps on this Mac. Never on the public address
 *   --allow-shell   lets ChatGPT use a shell on this computer, through the terminal demo
 *
 * `PUBLIC_URL` is the address of your own tunnel to port 3121. The demos use their own ports, 100 above the usual
 * ones, so that this also works while `pnpm start` runs.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs, parseEnv } from "node:util";
import { DEFAULT_DEMO_SERVERS } from "@mcp-realtime/ext-realtime/protocol";
import { extensionId } from "../computer-ears-server/src/extension.js";
import { Gateway } from "./gateway.js";
import { withoutShell } from "./policy.js";
import { openTunnel } from "./tunnel.js";

const LOCAL_PORT = Number(process.env.GATEWAY_PORT ?? 3120);
const PUBLIC_PORT = LOCAL_PORT + 1;
const PORT_OFFSET = Number(process.env.DEMO_PORT_OFFSET ?? 100);
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 8_000;

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    local: { type: "boolean", default: false }, "allow-shell": { type: "boolean", default: false }, "computer-sound": { type: "boolean", default: false },
  },
});

// The roundtable can start agents that use the user's own model, and this address is public. It is also not tested in ChatGPT.
const DEMOS = DEFAULT_DEMO_SERVERS.filter(({ id }) => id !== "roundtable-server" && id !== "computer-ears-server");
/** It can record what this computer plays, so it is only there on request, and only at the local address. */
const EARS = DEFAULT_DEMO_SERVERS.filter(({ id }) => id === "computer-ears-server" && flags["computer-sound"]);

const children: ChildProcess[] = [];
let gateway: Gateway | undefined;
let stopping = false;
/** Waits for the demos, so that their ports are free when this ends. */
async function stop(code = 0): Promise<never> {
  if (!stopping) {
    stopping = true;
    const ended = children.map((child) => child.exitCode !== null || child.signalCode !== null || child.pid === undefined
      || new Promise((resolve) => child.once("exit", resolve)));
    for (const child of children) child.kill("SIGTERM");
    void gateway?.close();
    await Promise.race([Promise.all(ended), new Promise((resolve) => setTimeout(resolve, STOP_TIMEOUT_MS))]);
    for (const child of children) child.kill("SIGKILL");
    process.exit(code);
  }
  return new Promise<never>(() => {});
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
function fail(message: string): Promise<never> {
  console.error(message);
  return stop(1);
}

const unknown = positionals.filter((name) => !DEMOS.some(({ id }) => id.startsWith(name)));
if (unknown.length) await fail(`Unknown demo: ${unknown.join(", ")}. Choose from: ${DEMOS.map(({ id }) => id.replace(/-server$/, "")).join(", ")}`);
const demos = [...DEMOS.filter(({ id }) => !positionals.length || positionals.some((name) => id.startsWith(name))), ...EARS]
  .map(({ id, port }) => ({ id, port: port + PORT_OFFSET, folder: fileURLToPath(new URL(`../${id}/`, import.meta.url)) }));

const unbuilt = demos.filter(({ folder }) => existsSync(`${folder}mcp-app.html`) && !existsSync(`${folder}dist/mcp-app.html`));
if (unbuilt.length) await fail(`Build the Apps first, with: pnpm build:demos (missing: ${unbuilt.map(({ id }) => id).join(", ")})`);

/** A demo's own settings, which Git ignores. */
const settings = (folder: string) => existsSync(`${folder}.env.local`) ? parseEnv(readFileSync(`${folder}.env.local`, "utf8")) : {};

for (const { id, port, folder } of demos) {
  // Not through pnpm, which would leave the server running when this stops.
  const child = spawn(process.execPath, ["--import", "tsx", "main.ts"], {
    cwd: folder, stdio: ["ignore", "ignore", "pipe"], env: { ...settings(folder), ...process.env, PORT: String(port), PUBLIC_URL: "", DIRECT_VIEW_URL: "", ...(EARS.length && { COMPUTER_EARS_APPS: "1" }) },
  });
  children.push(child);
  child.stderr!.on("data", (chunk: Buffer) => process.stderr.write(`[${id}] ${chunk}`));
  child.on("exit", (code) => { if (code && !stopping) console.error(`[${id}] stopped with code ${code}`); });
}

async function started({ id, port }: typeof demos[number]) {
  for (const end = Date.now() + START_TIMEOUT_MS; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) {
    const health = await fetch(`http://localhost:${port}/health`).then((response) => response.json() as Promise<{ name: string }>).catch(() => undefined);
    if (health?.name === id) return true;
  }
  return false;
}
const running = await Promise.all(demos.map(started));
const online = demos.filter((_, index) => running[index]);
if (!online.length) await fail("No demo started.");

/** Kept, so that the address in ChatGPT stays right if the tunnel's does. */
function addressKey(): string {
  const file = fileURLToPath(new URL("./.address-key", import.meta.url));
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const key = randomBytes(24).toString("base64url");
  writeFileSync(file, key, { mode: 0o600 });
  return key;
}

gateway = new Gateway({
  upstreams: demos.map(({ id, port }) => ({ name: id, url: `http://localhost:${port}/mcp`, localOnly: EARS.some((ears) => ears.id === id) })),
  // Whoever may use this address can hear the computer.
  extensionId: EARS.length ? extensionId() : undefined,
  policy: flags["allow-shell"] ? undefined : withoutShell,
});
await gateway.listen(LOCAL_PORT).catch((error: Error) => fail(error.message));

let address: string | undefined;
if (!flags.local) {
  const key = addressKey();
  await gateway.listen(PUBLIC_PORT, key).catch((error: Error) => fail(error.message));
  const base = process.env.PUBLIC_URL?.trim().replace(/\/+$/, "")
    || await openTunnel(PUBLIC_PORT, (child) => children.push(child)).catch((error: Error) => fail(`${error.message}\n\nWithout a tunnel: pnpm chatgpt --local`));
  address = `${base}/${key}`;
}

const offline = demos.filter((demo) => !online.includes(demo));
console.log(`
${online.length} demos run: ${online.map(({ id }) => id.replace(/-server$/, "")).join(", ")}${offline.length ? `\nNot running: ${offline.map(({ id }) => id).join(", ")}` : ""}

  1. Load extensions/chatgpt-channels-polyfill in chrome://extensions, and refresh chatgpt.com.
     It connects to  http://localhost:${LOCAL_PORT}/mcp
${EARS.length ? "     Choose Computer sound there, and an app. ChatGPT Voice can then hear it, and the public address cannot.\n" : ""}${address ? `
  2. In https://chatgpt.com/plugins choose + > Add custom MCP server, with no authentication:
       ${address}/mcp
     For one demo with fewer tools:  ${address}/${online[0]!.id}/mcp

  3. In a chat, ask ChatGPT to open a demo. When its App appears, choose Connect in the MCP Channels panel.

Keep this address secret: whoever has it can use the demos on this computer until you stop them.
${flags["allow-shell"] ? "ChatGPT may run any command on this computer, in the terminal demo." : "ChatGPT may not use a shell. --allow-shell changes that."}
` : `
ChatGPT cannot call the demos' tools without a tunnel. Leave out --local for that.
Without tools, choose a source in the MCP Channels panel and attach it.
`}`);
