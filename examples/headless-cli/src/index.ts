/**
 * Headless MCP Realtime CLI Client (WebSocket + WebRTC).
 *
 * Proves that the exact same MCP servers (security-cam-server, collab-canvas-server, live-ops-server)
 * work identically in a zero-UI headless environment (CLI / voice device / automation daemon)
 * across BOTH WebSocket (JSON + binary frames) and WebRTC (RTP media + DataChannel)
 * without loading any iframe or MCP App bundle.
 *
 * Usage:
 *   pnpm cli --url http://localhost:3101/mcp --send '{"type":"ptz:move","direction":"left","actor":"model"}' --duration 4
 *   pnpm cli --url http://localhost:3102/mcp --source collab-canvas --duration 3
 *   pnpm cli --url http://localhost:3103/mcp --source ops-telemetry --duration 4
 */

import {
  connectSource, createRealtimeClientExtension, listSources, type RealtimeConnection,
} from "@mcp-realtime/ext-realtime/client";
import { REALTIME_EXTENSION_ID, type RealtimeProfile, type RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import readline from "node:readline";
import { RTCPeerConnection, useOPUS, useVP8 } from "werift";
import WebSocket from "ws";

function parseArgs(argv: string[]) {
  const get = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  return {
    url: get("--url") ?? "http://localhost:3103/mcp",
    sourceId: get("--source"),
    profile: get("--profile") as RealtimeProfile | undefined,
    durationSec: Number(get("--duration") ?? "0"),
    sendJson: get("--send"),
    listOnly: argv.includes("--list"),
    terminal: argv.includes("--terminal"),
  };
}

/** `werift` as the browser API that the realtime client expects. */
function createPeer(config: RTCConfiguration, onRtp: (kind: string, bytes: number) => void) {
  const iceServers = (config.iceServers ?? []).flatMap(({ urls, username, credential }) => [urls].flat()
    .filter((url) => !url.startsWith("turns:"))
    .map((url) => ({ urls: url.split("?")[0], username, credential })));
  const peer = new RTCPeerConnection({
    codecs: { audio: [useOPUS()], video: [useVP8()] }, iceServers, bundlePolicy: "max-bundle",
  });
  peer.onTrack.subscribe((track) => {
    console.log(`[headless-cli] Remote track attached (kind=${track.kind})`);
    track.onReceiveRtp.subscribe((rtp) => onRtp(track.kind, rtp.payload.byteLength));
  });
  return peer as unknown as globalThis.RTCPeerConnection;
}

async function run(client: Client, source: RealtimeSource, args: ReturnType<typeof parseArgs>): Promise<void> {
  if (args.terminal && source.id !== "ops-pty") throw new Error("--terminal requires --source ops-pty.");
  const rtp = { video: { packets: 0, bytes: 0 }, audio: { packets: 0, bytes: 0 } };
  const connection = await connectSource(client, source, {
    profile: args.profile,
    WebSocket: WebSocket as never,
    createPeer: (config) => createPeer(config, (kind, bytes) => {
      const total = rtp[kind as keyof typeof rtp];
      total.packets += 1;
      total.bytes += bytes;
    }),
  });

  console.log(`[headless-cli] Connected! connectionId=${connection.connectionId}`);
  if (args.terminal) {
    try {
      await runPtyTerminal(connection, args);
    } finally {
      await connection.close();
    }
    return;
  }
  console.log(`[headless-cli] Type JSON + Enter to send on the source, or Ctrl-C to close.\n`);

  const from = connection.profile === "webrtc" ? "← (DataChannel)" : "←";
  const log = (...message: unknown[]) => console.log(`[${new Date().toISOString()}]`, ...message);
  connection.onApp((payload) => log(from, JSON.stringify(payload)));
  connection.onBinary((bytes) => log(from, `[binary frame: ${bytes.byteLength} bytes]`));
  connection.onObservation(({ seq, content }) => log(`observation ${seq}`, JSON.stringify(content)));

  const send = (payload: unknown) => {
    log("→", JSON.stringify(payload));
    connection.sendApp(payload);
  };
  if (args.sendJson) send(JSON.parse(args.sendJson));

  const input = readline.createInterface({ input: process.stdin, output: process.stdout });
  input.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      send(JSON.parse(trimmed));
    } catch {
      send(source.id === "ops-pty"
        ? { type: "pty:input", data: line + "\r", actor: "human" }
        : { type: "input", text: trimmed, actor: "cli" });
    }
  });

  const statsTimer = source.media?.length ? setInterval(() => {
    const { video, audio } = rtp;
    log(`VP8 RTP packets=${video.packets}, bytes=${video.bytes}; Opus RTP packets=${audio.packets}, bytes=${audio.bytes}`);
  }, 1000) : undefined;

  await new Promise<void>((resolve) => {
    connection.onStateChange(() => resolve());
    process.once("SIGINT", () => resolve());
    process.once("SIGTERM", () => resolve());
    if (args.durationSec > 0) setTimeout(resolve, args.durationSec * 1000);
  });
  clearInterval(statsTimer);
  input.close();
  console.log(connection.ended
    ? `\n[headless-cli] The server ended ${connection.connectionId}: ${connection.ended}.`
    : `\n[headless-cli] Closing ${connection.connectionId}...`);
  await connection.close();
}

async function runPtyTerminal(
  session: RealtimeConnection,
  args: ReturnType<typeof parseArgs>,
): Promise<void> {
  const { stdin, stdout } = process;
  const dimensions = () => ({
    cols: Math.max(2, Math.min(500, stdout.columns || 80)),
    rows: Math.max(1, Math.min(200, stdout.rows || 24)),
  });
  const start = args.sendJson ? JSON.parse(args.sendJson) : { type: "pty:start", ...dimensions() };
  const wasRaw = stdin.isRaw;
  let running = false;
  const onMessage = session.onApp((payload) => {
    const message = payload as { type: string; data?: string; bytes?: string; message?: string; running?: boolean };
    if (message.type === "pty:output") {
      stdout.write(message.bytes === undefined ? message.data ?? "" : Buffer.from(message.bytes, "base64"));
    } else if (message.type === "pty:state") {
      running = Boolean(message.running);
    } else if (message.type === "pty:error") {
      console.error(`[headless-cli] ${message.message}`);
    }
  });
  const resize = () => {
    if (running) session.sendApp({ type: "pty:resize", ...dimensions() });
  };
  console.log("[headless-cli] Ctrl-C interrupts the foreground job. Ctrl-] disconnects.\n");

  await new Promise<void>((resolve) => {
    const close = () => {
      clearTimeout(timer);
      onMessage();
      onState();
      stdin.off("data", input);
      stdin.off("end", close);
      stdin.pause();
      if (stdin.isTTY) stdin.setRawMode(wasRaw);
      stdout.off("resize", resize);
      process.off("SIGTERM", close);
      process.off("SIGINT", close);
      resolve();
    };
    const input = (data: Buffer) => {
      if (data.includes(0x1d)) {
        close();
        return;
      }
      if (running) {
        for (let offset = 0; offset < data.length; offset += 12_288) {
          session.sendApp({
            type: "pty:input", encoding: "base64", actor: "human",
            data: data.subarray(offset, offset + 12_288).toString("base64"),
          });
        }
      }
    };
    const onState = session.onStateChange(close);
    const timer = args.durationSec > 0 ? setTimeout(close, args.durationSec * 1000) : undefined;
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.on("data", input);
    if (!args.durationSec) stdin.once("end", close);
    stdout.on("resize", resize);
    process.once("SIGTERM", close);
    process.once("SIGINT", close);
    session.sendApp(start);
  });
}

async function main() {
  process.stdout.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") process.exit(0);
  });
  const args = parseArgs(process.argv.slice(2));
  console.log(`[headless-cli] Connecting to stateless MCP server: ${args.url}`);

  const client = new Client(
    { name: "mcp-realtime-headless-cli", version: "0.1.0" },
    {
      versionNegotiation: { mode: "auto" },
      extensions: [createRealtimeClientExtension()],
    },
  );

  const transport = new StreamableHTTPClientTransport(new URL(args.url));
  await client.connect(transport);
  const info = client.getServerVersion();
  const caps = client.getServerCapabilities() as Record<string, any> | undefined;

  console.log(
    `[headless-cli] Server: ${info?.name ?? "unknown"} v${info?.version ?? "?"} (protocol=${transport.protocolVersion ?? "unknown"})`,
  );
  console.log(
    `[headless-cli] Extension ${REALTIME_EXTENSION_ID}:`,
    JSON.stringify(caps?.extensions?.[REALTIME_EXTENSION_ID] ?? null),
  );

  const sources = await listSources(client);
  console.log(`[headless-cli] realtime/list (${sources.length}):`);
  for (const { id, title, profiles, media = [], data = [] } of sources) {
    const tracks = media.map(({ kind, direction }) => `${kind} ${direction}`);
    console.log(`  - ${id} (${title}) | profiles=[${profiles.join(",")}] | media=[${tracks.join(",")}] | data=[${data.join(",")}]`);
  }

  if (args.listOnly || sources.length === 0) {
    await client.close();
    return;
  }

  const source = args.sourceId ? sources.find(({ id }) => id === args.sourceId) : sources[0];
  if (!source) throw new Error(`Unknown source "${args.sourceId}".`);
  await run(client, source, args);

  await client.close();
  process.exit(0);
}

main().catch((err) => {
  console.error("[headless-cli] Fatal:", err);
  process.exit(1);
});
