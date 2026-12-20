/**
 * Headless MCP Realtime Channels CLI Client.
 *
 * Proves that the exact same MCP servers (security-cam-server, collab-canvas-server, live-ops-server)
 * work identically in a zero-UI headless environment (CLI / voice device / automation daemon)
 * without loading any iframe or MCP App bundle.
 *
 * Usage:
 *   pnpm cli --url http://localhost:3103/mcp
 *   pnpm cli --url http://localhost:3103/mcp --channel ops-telemetry --duration 10
 */

import {
  createChannelsClientExtension,
  listChannels,
  openWebSocketChannelSession,
} from "@mcp-realtime/ext-channels/client";
import { CHANNEL_EXTENSION_ID } from "@mcp-realtime/ext-channels/protocol";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import readline from "node:readline";
import WebSocket from "ws";

function parseArgs(argv: string[]) {
  const get = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  return {
    url: get("--url") ?? "http://localhost:3103/mcp",
    channelId: get("--channel"),
    durationSec: Number(get("--duration") ?? "0"),
    sendJson: get("--send"),
    listOnly: argv.includes("--list"),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  console.log(`[headless-cli] Connecting to stateless MCP server: ${args.url}`);

  const client = new Client(
    { name: "mcp-realtime-headless-cli", version: "0.1.0" },
    { extensions: [createChannelsClientExtension()] },
  );

  await client.connect(new StreamableHTTPClientTransport(new URL(args.url)));
  const info = client.getServerVersion();
  const caps = client.getServerCapabilities() as Record<string, any> | undefined;

  console.log(`[headless-cli] Server: ${info?.name ?? "unknown"} v${info?.version ?? "?"}`);
  console.log(
    `[headless-cli] Extension ${CHANNEL_EXTENSION_ID}:`,
    JSON.stringify(caps?.extensions?.[CHANNEL_EXTENSION_ID] ?? null),
  );

  const channels = await listChannels(client);
  console.log(`[headless-cli] channels/list (${channels.length}):`);
  for (const ch of channels) {
    console.log(
      `  - ${ch.id} (${ch.title}) | transports=[${ch.transports.join(",")}] | media=[${ch.media.join(",")}]${ch.appUri ? ` | app=${ch.appUri} (ignored in headless mode)` : ""}`,
    );
  }

  if (args.listOnly || channels.length === 0) {
    await client.close();
    return;
  }

  const target =
    (args.channelId ? channels.find((c) => c.id === args.channelId) : undefined) ??
    channels.find((c) => c.transports.includes("websocket")) ??
    channels[0];

  if (!target.transports.includes("websocket")) {
    console.log(
      `[headless-cli] Channel "${target.id}" uses WebRTC only (${target.transports.join(",")}). Control-plane discovery succeeded headlessly; use realtime-host for browser WebRTC media rendering.`,
    );
    await client.close();
    return;
  }

  console.log(`[headless-cli] Opening host-owned WebSocket channel: ${target.id}...`);
  const session = await openWebSocketChannelSession(client, target.id, {
    params: target.defaultParams,
    WebSocketCtor: WebSocket as any,
  });

  console.log(`[headless-cli] Connected! sessionId=${session.sessionId}`);
  console.log(`[headless-cli] Type JSON + Enter to send on the channel, or Ctrl-C to close.\n`);

  session.onData((payload, meta) => {
    console.log(`[${new Date(meta.timestamp).toISOString()}] ←`, JSON.stringify(payload));
  });

  if (args.sendJson) {
    const parsed = JSON.parse(args.sendJson);
    console.log(`[headless-cli] →`, JSON.stringify(parsed));
    session.send(parsed);
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const payload = JSON.parse(trimmed);
      session.send(payload);
    } catch {
      session.send({ type: "input", text: trimmed, actor: "cli" });
    }
  });

  const shutdown = async () => {
    console.log(`\n[headless-cli] Closing channel ${session.sessionId}...`);
    rl.close();
    await session.close();
    await client.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  if (args.durationSec > 0) {
    setTimeout(shutdown, args.durationSec * 1000);
  }
}

main().catch((err) => {
  console.error("[headless-cli] Fatal:", err);
  process.exit(1);
});
