/**
 * Headless MCP Realtime Channels CLI Client (WebSocket + WebRTC).
 *
 * Proves that the exact same MCP servers (security-cam-server, collab-canvas-server, live-ops-server)
 * work identically in a zero-UI headless environment (CLI / voice device / automation daemon)
 * across BOTH WebSocket (JSON + binary frames) and WebRTC (VP8 RTP video + DataChannel)
 * without loading any iframe or MCP App bundle.
 *
 * Usage:
 *   pnpm cli --url http://localhost:3101/mcp --send '{"type":"ptz:move","direction":"left","actor":"model"}' --duration 4
 *   pnpm cli --url http://localhost:3102/mcp --channel collab-canvas --duration 3
 *   pnpm cli --url http://localhost:3103/mcp --channel ops-telemetry --duration 4
 */

import {
  closeChannel,
  createChannelsClientExtension,
  listChannels,
  openChannel,
  openWebSocketChannelSession,
} from "@mcp-realtime/ext-channels/client";
import { CHANNEL_EXTENSION_ID, type ChannelDescriptor } from "@mcp-realtime/ext-channels/protocol";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import readline from "node:readline";
import { RTCPeerConnection, useVP8 } from "werift";
import WebSocket from "ws";

function parseArgs(argv: string[]) {
  const get = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };
  return {
    url: get("--url") ?? "http://localhost:3103/mcp",
    channelId: get("--channel"),
    transport: get("--transport") as "websocket" | "webrtc" | undefined,
    durationSec: Number(get("--duration") ?? "0"),
    sendJson: get("--send"),
    listOnly: argv.includes("--list"),
    terminal: argv.includes("--terminal"),
  };
}

function summarizeSchemaOps(schema?: Record<string, unknown>): string[] {
  if (!schema || typeof schema !== "object") return [];
  const ops = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const props = obj.properties as Record<string, Record<string, unknown>> | undefined;
    if (typeof props?.type?.const === "string") ops.add(props.type.const);
    for (const k of ["anyOf", "oneOf"]) {
      if (Array.isArray(obj[k])) {
        for (const item of obj[k] as unknown[]) walk(item);
      }
    }
  };
  walk(schema);
  return Array.from(ops);
}

async function runHeadlessWebRTC(
  client: Client,
  target: ChannelDescriptor,
  args: ReturnType<typeof parseArgs>,
): Promise<void> {
  console.log(`[headless-cli] Opening host-owned WebRTC channel (werift): ${target.id}...`);

  const iceServers = (target.iceServers ?? []).flatMap((entry) => {
    const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    return urls
      .filter((rawUrl) => !rawUrl.startsWith("turns:"))
      .map((rawUrl) => rawUrl.split("?")[0])
      .filter((url) => url.startsWith("stun:") || url.startsWith("turn:"))
      .map((url) => ({
        urls: url,
        ...(entry.username ? { username: entry.username } : {}),
        ...(entry.credential ? { credential: entry.credential } : {}),
      }));
  });
  const hasTurn = iceServers.some((s) => s.urls.startsWith("turn:"));

  const pc = new RTCPeerConnection({
    codecs: { video: [useVP8()] },
    iceServers,
    forceTurnTCP: false,
    bundlePolicy: "max-bundle",
  });

  let rtpPackets = 0;
  let rtpBytes = 0;

  if (target.media.includes("video")) {
    const transceiver = pc.addTransceiver("video", { direction: "recvonly" });
    transceiver.onTrack.subscribe((track) => {
      console.log(`[headless-cli] [webrtc-video] Remote track attached (kind=${track.kind})`);
      track.onReceiveRtp.subscribe((rtp) => {
        rtpPackets += 1;
        rtpBytes += rtp.payload.byteLength;
      });
    });
  }

  const label = "mcp-control";
  const dc = pc.createDataChannel(label, { ordered: true });
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  if (iceServers.length > 0 && pc.iceGatheringState !== "complete") {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500);
      const sub = pc.iceGatheringStateChange.subscribe((state) => {
        if (state === "complete") {
          clearTimeout(timer);
          sub.unSubscribe();
          resolve();
        }
      });
    });
  }

  const rawOfferSdp = pc.localDescription!.sdp;
  const offerSdp = hasTurn && /\styp (?:srflx|relay)\b/.test(rawOfferSdp)
    ? rawOfferSdp.split(/\r?\n/).filter((l) => !/^a=candidate:.*\styp host\b/.test(l)).join("\r\n")
    : rawOfferSdp;

  const opened = await openChannel(client, {
    channelId: target.id,
    transport: "webrtc",
    params: target.defaultParams,
    offerSdp,
    dataChannelLabel: label,
  });

  if (opened.transport !== "webrtc") {
    pc.close();
    throw new Error(`Expected webrtc open result, got ${opened.transport}`);
  }

  const answerSdp = hasTurn && /\styp (?:srflx|relay)\b/.test(opened.answerSdp)
    ? opened.answerSdp.split(/\r?\n/).filter((l) => !/^a=candidate:.*\styp host\b/.test(l)).join("\r\n")
    : opened.answerSdp;
  await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
  console.log(`[headless-cli] WebRTC negotiated! sessionId=${opened.sessionId}`);

  const statsTimer = setInterval(() => {
    console.log(
      `[headless-cli] [webrtc-video] VP8 RTP packets=${rtpPackets}, bytes=${rtpBytes}, state=${pc.connectionState}`,
    );
  }, 1000);

  let sentInitial = false;
  const maybeSendInitial = () => {
    if (sentInitial || !args.sendJson || dc.readyState !== "open") return;
    sentInitial = true;
    console.log(`[headless-cli] → (DataChannel)`, args.sendJson);
    dc.send(args.sendJson);
  };

  dc.stateChange.subscribe((state) => {
    console.log(`[headless-cli] DataChannel "${label}" state=${state}`);
    if (state === "open") maybeSendInitial();
  });

  dc.onMessage.subscribe((msg) => {
    const text = typeof msg === "string" ? msg : msg.toString("utf8");
    console.log(`[${new Date().toISOString()}] ← (DataChannel)`, text);
  });

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed || dc.readyState !== "open") return;
    dc.send(trimmed);
  });

  await new Promise<void>((resolve) => {
    let done = false;
    const shutdown = async () => {
      if (done) return;
      done = true;
      clearInterval(statsTimer);
      rl.close();
      console.log(
        `\n[headless-cli] Closing WebRTC channel ${opened.sessionId} (total VP8 RTP packets=${rtpPackets}, bytes=${rtpBytes})...`,
      );
      try {
        dc.close();
      } catch {}
      await pc.close().catch(() => {});
      await closeChannel(client, opened.sessionId).catch(() => {});
      resolve();
    };

    process.once("SIGINT", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());
    if (args.durationSec > 0) {
      setTimeout(() => void shutdown(), args.durationSec * 1000);
    }
  });
}

async function runHeadlessWebSocket(
  client: Client,
  target: ChannelDescriptor,
  args: ReturnType<typeof parseArgs>,
): Promise<void> {
  if (args.terminal && target.id !== "ops-pty") throw new Error("--terminal requires --channel ops-pty.");
  console.log(`[headless-cli] Opening host-owned WebSocket channel: ${target.id}...`);
  const session = await openWebSocketChannelSession(client, target.id, {
    params: target.defaultParams,
    WebSocketCtor: WebSocket as any,
  });

  console.log(`[headless-cli] Connected! sessionId=${session.sessionId}`);
  if (args.terminal) {
    try {
      await runPtyTerminal(session, args);
    } finally {
      await session.close();
    }
    return;
  }
  console.log(`[headless-cli] Type JSON + Enter to send on the channel, or Ctrl-C to close.\n`);

  session.onData((payload, meta) => {
    if (meta.isBinary && payload instanceof Uint8Array) {
      console.log(
        `[${new Date(meta.timestamp).toISOString()}] ← [binary frame: ${payload.byteLength} bytes]`,
      );
      return;
    }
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
      session.send(JSON.parse(trimmed));
    } catch {
      session.send(target.id === "ops-pty"
        ? { type: "pty:input", data: line + "\r", actor: "human" }
        : { type: "input", text: trimmed, actor: "cli" });
    }
  });

  await new Promise<void>((resolve) => {
    let done = false;
    const shutdown = async () => {
      if (done) return;
      done = true;
      rl.close();
      console.log(`\n[headless-cli] Closing channel ${session.sessionId}...`);
      await session.close();
      resolve();
    };
    process.once("SIGINT", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());
    if (args.durationSec > 0) {
      setTimeout(() => void shutdown(), args.durationSec * 1000);
    }
  });
}

async function runPtyTerminal(
  session: Awaited<ReturnType<typeof openWebSocketChannelSession>>,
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
  const onMessage = session.onData((payload) => {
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
    if (running) session.send({ type: "pty:resize", ...dimensions() });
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
          session.send({
            type: "pty:input", encoding: "base64", actor: "human",
            data: data.subarray(offset, offset + 12_288).toString("base64"),
          });
        }
      }
    };
    const onState = session.onStateChange((state) => {
      if (state === "closed" || state === "error") close();
    });
    const timer = args.durationSec > 0 ? setTimeout(close, args.durationSec * 1000) : undefined;
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.on("data", input);
    if (!args.durationSec) stdin.once("end", close);
    stdout.on("resize", resize);
    process.once("SIGTERM", close);
    process.once("SIGINT", close);
    session.send(start);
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
      extensions: [createChannelsClientExtension()],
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
    `[headless-cli] Extension ${CHANNEL_EXTENSION_ID}:`,
    JSON.stringify(caps?.extensions?.[CHANNEL_EXTENSION_ID] ?? null),
  );

  const channels = await listChannels(client);
  console.log(`[headless-cli] channels/list (${channels.length}):`);
  for (const ch of channels) {
    const clientOps = summarizeSchemaOps(ch.clientMessageSchema);
    const serverOps = summarizeSchemaOps(ch.serverMessageSchema);
    console.log(
      `  - ${ch.id} (${ch.title}) | transports=[${ch.transports.join(",")}] | media=[${ch.media.join(",")}]${ch.appUri ? ` | app=${ch.appUri} (ignored headlessly)` : ""}`,
    );
    if (clientOps.length || serverOps.length) {
      console.log(
        `      schemas: client=[${clientOps.join(", ")}] | server=[${serverOps.join(", ")}]`,
      );
    }
  }

  if (args.listOnly || channels.length === 0) {
    await client.close();
    return;
  }

  const target =
    (args.channelId ? channels.find((c) => c.id === args.channelId) : undefined) ??
    channels[0];

  const chosenTransport =
    args.transport && target.transports.includes(args.transport)
      ? args.transport
      : target.transports.includes("webrtc") && !target.transports.includes("websocket")
        ? "webrtc"
        : target.transports[0];

  if (chosenTransport === "webrtc") {
    await runHeadlessWebRTC(client, target, args);
  } else {
    await runHeadlessWebSocket(client, target, args);
  }

  await client.close();
  process.exit(0);
}

main().catch((err) => {
  console.error("[headless-cli] Fatal:", err);
  process.exit(1);
});
