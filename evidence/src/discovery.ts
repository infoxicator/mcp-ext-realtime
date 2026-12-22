/**
 * Can a host use a live source on a server it has never seen? `pnpm evidence:discovery`
 *
 * For each design there are two servers, named and shaped the way two separate authors might. One generic
 * host tries both. It may use only what the server advertises and what the design itself defines, so it
 * contains no tool name, address or format of a particular server. This measures no timing.
 */
import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { Client } from "@modelcontextprotocol/client";
import type { McpServer } from "@modelcontextprotocol/server";
import { MediaStreamTrack, RtpHeader, RtpPacket, type RTCPeerConnection } from "werift";
import WebSocket, { WebSocketServer } from "ws";
import { z } from "zod";
import { connect, startBaselineServer } from "./lib/mcp.js";
import { sleep } from "./lib/util.js";
import { buildClip, FPS, type Clip } from "./lib/video.js";
import { createPeer, FrameAssembler, listVideoSources, openAudio, openVideo, startRealtimeServer, vp8Packets } from "./realtime-adapter.js";

/** The fields of the two simpler designs. A made-up name, because nobody has agreed on one. */
const LIVE = "example.org/live";
type Media = { kind: "audio" | "video"; direction: "server-to-host" | "host-to-server"; codec?: string };
type LiveTool = { connect: "webrtc"; media: Media[] };
type LiveAddress = { url: string; media: Media[]; expiresAt?: string };

const clip: Clip = await buildClip("discovery", 40, () => {});
const PACKET = Buffer.alloc(60, 1); // Stands for an Opus packet: only its arrival matters here.
/** Pushes the video over and over. */
function play(send: (frame: Buffer, timestamp: number) => void): () => void {
  let k = 0;
  const timer = setInterval(() => { send(clip.vp8[k % clip.vp8.length]!, k * (90_000 / FPS)); k += 1; }, 1000 / FPS);
  return () => clearInterval(timer);
}

interface Running { url: string; heard: () => number; close: () => Promise<void> }
interface Outcome { sawVideo: boolean; sentMicrophone: boolean; note: string }
interface Design {
  design: string;
  adds: string;
  servers: Array<() => Promise<Running>>;
  /** Written once, for any server of this design. */
  host: (url: string) => Promise<Outcome>;
}

async function mcp(register: (server: McpServer) => void, more: Partial<Parameters<typeof startBaselineServer>[0]> = {}) {
  const server = await startBaselineServer({ name: "discovery", register, ...more });
  return { server, url: `http://127.0.0.1:${server.port}/mcp` };
}

// ---- Tools only ----------------------------------------------------------------------------------

const image = (k: number) => ({ type: "image" as const, mimeType: "image/jpeg", data: clip.jpeg[k % 40]!.toString("base64") });
const toolServers: Design["servers"] = [
  async () => {
    let heard = 0;
    const { server, url } = await mcp((mcpServer) => {
      mcpServer.registerTool("camera_snapshot", { description: "The current camera frame.", annotations: { readOnlyHint: true } }, async () => ({ content: [image(Math.floor(Date.now() / 100))] }));
      mcpServer.registerTool("camera_video", { description: "One frame of live VP8 video, waiting until it exists.", annotations: { readOnlyHint: true },
        inputSchema: z.object({ frame: z.number().int(), level: z.number().int() }) }, async ({ frame }) => ({ content: [], structuredContent: { data: clip.vp8[frame % 40]!.toString("base64") } }));
      mcpServer.registerTool("transcribe_chunk", { description: "Takes the next part of a recording in progress and returns new words.",
        inputSchema: z.object({ first: z.number().int(), known: z.number().int(), audio: z.string() }) }, async () => { heard += 1; return { content: [] }; });
    });
    return { url, heard: () => heard, close: server.close };
  },
  async () => {
    let heard = 0;
    const { server, url } = await mcp((mcpServer) => {
      mcpServer.registerTool("dock_view", { description: "Look at a loading dock.", annotations: { readOnlyHint: true }, inputSchema: z.object({ dock: z.string() }) }, async () => ({ content: [image(Math.floor(Date.now() / 100))] }));
      mcpServer.registerTool("dock_clip", { description: "Footage after a cursor.", annotations: { readOnlyHint: true }, inputSchema: z.object({ dock: z.string(), cursor: z.string().optional(), quality: z.enum(["low", "high"]) }) },
        async () => ({ content: [], structuredContent: { mp4: "", cursor: "c2" } }));
      mcpServer.registerTool("stt_push", { description: "Speech to text.", inputSchema: z.object({ session: z.string(), pcm: z.string(), last: z.boolean() }) }, async () => { heard += 1; return { content: [] }; });
    });
    return { url, heard: () => heard, close: server.close };
  },
];
/** The best a host can do without a rule for live tools: call read-only tools that need no input, and see if a picture comes back. */
async function toolHost(url: string): Promise<Outcome> {
  const client = await connect(url);
  try {
    const { tools } = await client.listTools();
    const safe = tools.filter((tool) => tool.annotations?.readOnlyHint && !(tool.inputSchema.required as string[] | undefined)?.length);
    let pictures = 0;
    for (const tool of safe) {
      for (let k = 0; k < 2; k += 1) {
        const { content } = await client.callTool({ name: tool.name, arguments: {} });
        pictures += (content as Array<{ type: string }>).filter(({ type }) => type === "image").length;
      }
    }
    const text = tools.filter(({ inputSchema }) => Object.values(inputSchema.properties ?? {}).some((property) => (property as { type?: string }).type === "string"));
    return {
      sawVideo: pictures >= 2, sentMicrophone: false,
      note: `${pictures >= 2 ? "Guessed that a tool with no input is a camera, and got single pictures." : "No tool can be called without knowing what to send."} ` +
        `${text.length} tools take a string; nothing says which of them wants audio.`,
    };
  } finally { await client.close(); }
}

// ---- A subscribed picture ------------------------------------------------------------------------

const pictureServer = (uri: string, title: string): Design["servers"][number] => async () => {
  let k = 0;
  const { server, url } = await mcp((mcpServer) => {
    mcpServer.registerResource(title, uri, { title, mimeType: "image/jpeg" }, async () => ({ contents: [{ uri, mimeType: "image/jpeg", blob: clip.jpeg[k % 40]!.toString("base64") }] }));
  });
  const timer = setInterval(() => { k += 5; server.resourceUpdated(uri); }, 500);
  return { url, heard: () => 0, close: async () => { clearInterval(timer); await server.close(); } };
};
/** Uses nothing beyond today's MCP: the media type says it is a picture, and a subscription says when it changed. */
async function pictureHost(url: string): Promise<Outcome> {
  const client = await connect(url);
  try {
    const picture = (await client.listResources()).resources.find(({ mimeType }) => mimeType?.startsWith("image/"));
    if (!picture) return { sawVideo: false, sentMicrophone: false, note: "No picture resource." };
    const pictures = new Set<string>();
    client.setNotificationHandler("notifications/resources/updated", async ({ params }) => {
      const { contents } = await client.readResource({ uri: params.uri });
      pictures.add((contents[0] as { blob: string }).blob);
    });
    const subscription = await client.listen({ resourceSubscriptions: [picture.uri] });
    await sleep(2500);
    await subscription.close();
    return { sawVideo: pictures.size >= 3, sentMicrophone: false, note: `${pictures.size >= 3 ? "Followed a changing picture" : `Got ${pictures.size} pictures`}. There is no audio in either direction, and nothing for a microphone.` };
  } finally { await client.close(); }
}

// ---- realtime/* ----------------------------------------------------------------------------------

const realtimeServer = (video: string, audio: string): Design["servers"][number] => async () => {
  let heard = 0;
  const server = await startRealtimeServer({
    video: [{ id: video, title: "Camera", watch: play }], audio: [{ id: audio, title: "Speech", listen: () => () => { heard += 1; } }],
  });
  return { url: `http://127.0.0.1:${server.port}/mcp`, heard: () => heard, close: server.close };
};
async function realtimeHost(url: string): Promise<Outcome> {
  let frames = 0;
  const [camera] = await listVideoSources(url);
  const video = await openVideo(url, camera!.id, () => { frames += 1; });
  const microphone = await openAudio(url, "audio", () => {}, "kind");
  for (let k = 0; k < 50; k += 1) { microphone.send(PACKET); await sleep(20); }
  await sleep(500);
  await video.close();
  await microphone.close();
  return { sawVideo: frames >= 5, sentMicrophone: true, note: "Found both sources in the list, with kind and direction." };
}

// ---- An ordinary tool with agreed fields ---------------------------------------------------------

async function answer(offer: string, setUp: (peer: RTCPeerConnection) => void): Promise<{ answer: string; peer: RTCPeerConnection }> {
  const peer = createPeer();
  setUp(peer);
  await peer.setRemoteDescription({ type: "offer", sdp: offer });
  await peer.setLocalDescription(await peer.createAnswer());
  return { answer: peer.localDescription!.sdp, peer };
}
function sendVideo(peer: RTCPeerConnection): () => void {
  const track = new MediaStreamTrack({ kind: "video" });
  peer.addTransceiver(track, { direction: "sendonly" });
  let sequence = 0;
  return play((frame, timestamp) => { for (const packet of vp8Packets(frame, timestamp)) { packet.header.sequenceNumber = sequence = (sequence + 1) & 0xffff; track.writeRtp(packet); } });
}
const liveToolServer = (camera: string, microphone: string): Design["servers"][number] => async () => {
  let heard = 0;
  const stops: Array<() => void | Promise<void>> = [];
  const { server, url } = await mcp((mcpServer) => {
    const live = (name: string, media: Media[], setUp: (peer: RTCPeerConnection) => void) => mcpServer.registerTool(name, {
      description: "Opens a live connection. For the host, not the model.", inputSchema: z.object({ offer: z.string() }), _meta: { [LIVE]: { connect: "webrtc", media } satisfies LiveTool },
    }, async ({ offer }) => {
      const { answer: sdp, peer } = await answer(offer, setUp);
      stops.push(() => peer.close());
      return { content: [], structuredContent: { answer: sdp } };
    });
    live(camera, [{ kind: "video", direction: "server-to-host" }], (peer) => { stops.push(sendVideo(peer)); });
    live(microphone, [{ kind: "audio", direction: "host-to-server" }], (peer) => { peer.onTrack.subscribe((track) => track.onReceiveRtp.subscribe(() => { heard += 1; })); });
  });
  return { url, heard: () => heard, close: async () => { for (const stop of stops) await stop(); await server.close(); } };
};
async function liveToolHost(url: string): Promise<Outcome> {
  const client = await connect(url);
  const { tools } = await client.listTools();
  const live = tools.flatMap((tool) => { const fields = tool._meta?.[LIVE] as LiveTool | undefined; return fields?.connect === "webrtc" ? [{ name: tool.name, ...fields }] : []; });
  const open = async (name: string, setUp: (peer: RTCPeerConnection) => void) => {
    const peer = createPeer();
    setUp(peer);
    peer.createDataChannel("live");
    await peer.setLocalDescription(await peer.createOffer());
    const result = await client.callTool({ name, arguments: { offer: peer.localDescription!.sdp } });
    await peer.setRemoteDescription({ type: "answer", sdp: (result.structuredContent as { answer: string }).answer });
    return peer;
  };
  let frames = 0;
  const peers: RTCPeerConnection[] = [];
  let sent = false;
  for (const { name, media } of live) {
    const [item] = media;
    if (item!.direction === "server-to-host") {
      const parts = new FrameAssembler(() => { frames += 1; });
      peers.push(await open(name, (peer) => { peer.addTransceiver("video", { direction: "recvonly" }); peer.onTrack.subscribe((track) => track.onReceiveRtp.subscribe((rtp) => parts.add(rtp))); }));
      continue;
    }
    const track = new MediaStreamTrack({ kind: "audio" });
    const peer = await open(name, (opened) => { opened.addTransceiver(track, { direction: "sendonly" }); });
    peers.push(peer);
    if (peer.connectionState !== "connected") await peer.connectionStateChange.watch((state) => state === "connected", 5000);
    for (let k = 0; k < 50; k += 1) { track.writeRtp(new RtpPacket(new RtpHeader({ sequenceNumber: k, timestamp: k * 960, payloadType: 96 }), PACKET)); await sleep(20); }
    sent = true;
  }
  await sleep(500);
  for (const peer of peers) await peer.close();
  await client.close();
  return { sawVideo: frames >= 5, sentMicrophone: sent, note: `Found the live tools by their fields. A host that does not know the fields shows the model all ${live.length} of them.` };
}

// ---- An agreed address ---------------------------------------------------------------------------

/** One WebSocket message for each packet or frame. The address says what they hold. */
const addressServer = (path: string, name: string): Design["servers"][number] => async () => {
  let heard = 0;
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => wss.once("listening", resolve));
  const address = (kind: string) => `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/${path}/${kind}`;
  wss.on("connection", (socket, request) => {
    if (request.url!.endsWith("video")) { const stop = play((frame) => socket.send(frame)); socket.on("close", stop); }
    socket.on("message", () => { heard += 1; });
  });
  const { server, url } = await mcp((mcpServer) => {
    for (const media of [{ kind: "video", direction: "server-to-host", codec: "vp8" }, { kind: "audio", direction: "host-to-server", codec: "opus" }] as const) {
      const uri = `${name}://${media.kind}`;
      mcpServer.registerResource(`${name} ${media.kind}`, uri, { title: `${name} ${media.kind}`, _meta: { [LIVE]: { url: address(media.kind), media: [media] } satisfies LiveAddress } },
        async () => ({ contents: [{ uri, text: "Live." }] }));
    }
  });
  return { url, heard: () => heard, close: async () => { for (const socket of wss.clients) socket.terminate(); wss.close(); await server.close(); } };
};
async function addressHost(url: string): Promise<Outcome> {
  const client: Client = await connect(url);
  const { resources } = await client.listResources();
  let frames = 0;
  let sent = false;
  let leaked = false;
  for (const resource of resources) {
    const live = resource._meta?.[LIVE] as LiveAddress | undefined;
    if (!live) continue;
    const socket = new WebSocket(live.url);
    await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    if (live.media[0]!.direction === "server-to-host") {
      socket.on("message", () => { frames += 1; });
      await sleep(1000);
      // Anyone who has the address, but never spoke MCP to this server.
      const stranger = new WebSocket(live.url);
      leaked = await new Promise((resolve) => { stranger.once("message", () => resolve(true)); stranger.once("error", () => resolve(false)); });
      stranger.terminate();
    } else { for (let k = 0; k < 50; k += 1) { socket.send(PACKET); await sleep(20); } sent = true; }
    socket.terminate();
  }
  await client.close();
  return { sawVideo: frames >= 5, sentMicrophone: sent, note: leaked ? "Connected from the address alone. So did a stranger with the address and no MCP access." : "Connected from the address alone." };
}

// ---- A fresh address from reading a resource, for WebRTC over plain HTTP ---------------------------

/** Every read, which MCP authorizes, gives an address that works once and briefly. The offer and answer follow WHIP and WHEP. */
const whepServer = (scheme: string): Design["servers"][number] => async () => {
  let heard = 0;
  const tickets = new Map<string, { kind: "audio" | "video"; until: number }>();
  const stops: Array<() => void | Promise<void>> = [];
  let base = "";
  const { server, url } = await mcp((mcpServer) => {
    for (const media of [{ kind: "video", direction: "server-to-host" }, { kind: "audio", direction: "host-to-server" }] as const) {
      const uri = `${scheme}://${media.kind}`;
      mcpServer.registerResource(`${scheme} ${media.kind}`, uri, { title: `${scheme} ${media.kind}`, _meta: { [LIVE]: { media: [media] } } }, async () => {
        const ticket = crypto.randomUUID();
        tickets.set(ticket, { kind: media.kind, until: Date.now() + 30_000 });
        return { contents: [{ uri, text: "Live.", _meta: { [LIVE]: { url: `${base}/live/${ticket}`, media: [media] } satisfies LiveAddress } }] };
      });
    }
  }, {
    other: (req, res) => {
      const ticket = /^\/live\/(.+)$/.exec(req.url ?? "")?.[1];
      if (!ticket) return false;
      const found = tickets.get(ticket);
      tickets.delete(ticket);
      void (async () => {
        let offer = "";
        for await (const part of req) offer += part;
        if (!found || found.until < Date.now()) return res.writeHead(404).end();
        const { answer: sdp, peer } = await answer(offer, (opened) => {
          if (found.kind === "video") stops.push(sendVideo(opened));
          else opened.onTrack.subscribe((track) => track.onReceiveRtp.subscribe(() => { heard += 1; }));
        });
        stops.push(() => peer.close());
        res.writeHead(201, { "content-type": "application/sdp" }).end(sdp);
      })();
      return true;
    },
  });
  base = url.replace("/mcp", "");
  return { url, heard: () => heard, close: async () => { for (const stop of stops) await stop(); await server.close(); } };
};
async function whepHost(url: string): Promise<Outcome> {
  const client = await connect(url);
  const { resources } = await client.listResources();
  const post = (to: string, offer: string) => fetch(to, { method: "POST", headers: { "content-type": "application/sdp" }, body: offer });
  let frames = 0;
  let sent = false;
  let reused = 0;
  const peers: RTCPeerConnection[] = [];
  for (const resource of resources.filter(({ _meta }) => _meta?.[LIVE])) {
    const live = (await client.readResource({ uri: resource.uri })).contents[0]!._meta![LIVE] as LiveAddress;
    const peer = createPeer();
    peers.push(peer);
    const track = new MediaStreamTrack({ kind: "audio" });
    const sends = live.media[0]!.direction === "host-to-server";
    if (sends) peer.addTransceiver(track, { direction: "sendonly" });
    else {
      const parts = new FrameAssembler(() => { frames += 1; });
      peer.addTransceiver("video", { direction: "recvonly" });
      peer.onTrack.subscribe((incoming) => incoming.onReceiveRtp.subscribe((rtp) => parts.add(rtp)));
    }
    await peer.setLocalDescription(await peer.createOffer());
    const response = await post(live.url, peer.localDescription!.sdp);
    await peer.setRemoteDescription({ type: "answer", sdp: await response.text() });
    reused = (await post(live.url, peer.localDescription!.sdp)).status; // A stranger with a copy of the address.
    if (peer.connectionState !== "connected") await peer.connectionStateChange.watch((state) => state === "connected", 5000);
    if (sends) {
      for (let k = 0; k < 50; k += 1) { track.writeRtp(new RtpPacket(new RtpHeader({ sequenceNumber: k, timestamp: k * 960, payloadType: 96 }), PACKET)); await sleep(20); }
      sent = true;
    }
  }
  await sleep(500);
  for (const peer of peers) await peer.close();
  await client.close();
  return { sawVideo: frames >= 5, sentMicrophone: sent, note: `Read the resource, then posted an offer to the address in it. A copy of the address, used again, got HTTP ${reused}.` };
}

const designs: Design[] = [
  { design: "Tools only", adds: "nothing", servers: toolServers, host: toolHost },
  { design: "Subscribed picture resource", adds: "nothing", servers: [pictureServer("camera://bay/now", "Loading bay"), pictureServer("https://yard.example/latest.jpg", "yard")], host: pictureHost },
  { design: "realtime/list and realtime/open", adds: "an extension with three methods", servers: [realtimeServer("camera", "speech"), realtimeServer("dock-7", "dictation")], host: realtimeHost },
  { design: "Tool with agreed fields for the offer and answer", adds: "one _meta field, and agreed input and output", servers: [liveToolServer("open_camera", "open_microphone"), liveToolServer("dock_live", "dictate")], host: liveToolHost },
  { design: "Agreed live address on a resource (WebSocket)", adds: "one _meta field, and an agreed frame format", servers: [addressServer("cam", "camera"), addressServer("v2/streams", "dock")], host: addressHost },
  { design: "Fresh address from reading a resource (WebRTC over WHIP/WHEP)", adds: "one _meta field; no new MCP method", servers: [whepServer("camera"), whepServer("dock")], host: whepHost },
];

// Nothing here measures time, so the designs can run together.
const rows = await Promise.all(designs.map(async ({ design, adds, servers, host }) => {
  const outcomes: Array<Outcome & { microphoneArrived: boolean }> = [];
  for (const start of servers) {
    const server = await start();
    const outcome = await host(server.url).catch((error: Error): Outcome => ({ sawVideo: false, sentMicrophone: false, note: `Failed: ${error.message}` }));
    outcomes.push({ ...outcome, microphoneArrived: server.heard() > 0 });
    await server.close();
  }
  return { design, adds, servers: outcomes };
}));
for (const { design, servers } of rows) {
  console.log(`${design}: ${servers.map(({ sawVideo, microphoneArrived, note }) => `video ${sawVideo ? "yes" : "no"}, microphone ${microphoneArrived ? "yes" : "no"}. ${note}`).join(" | ")}`);
}
const results = fileURLToPath(new URL("../results/", import.meta.url));
writeFileSync(`${results}discovery.json`, `${JSON.stringify({ date: new Date().toISOString().slice(0, 10), rows }, null, 1)}\n`);
process.exit(0);
