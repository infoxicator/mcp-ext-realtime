/**
 * Every call to the realtime package is in this file, so a change of API touches nothing else.
 *
 * The rest of the harness sees sources, observations, frames and audio, in the terms of
 * proposals/realtime/contract.md. This version runs on `@mcp-realtime/ext-channels`.
 */
import type { AddressInfo } from "node:net";
import {
  createChannelsClientExtension, listChannels, openChannel, openWebSocketChannelSession,
} from "@mcp-realtime/ext-channels/client";
import { ChannelRegistry, startRealtimeMcpServer } from "@mcp-realtime/ext-channels/server";
import type { Client } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import {
  MediaStreamTrack, RTCPeerConnection, RtpHeader, RtpPacket, usePCMU, useVP8, Vp8RtpPayload, type RTCDataChannel,
} from "werift";
import WebSocket from "ws";
import { connect } from "./lib/mcp.js";
import { now } from "./lib/util.js";

export const REALTIME_API = "@mcp-realtime/ext-channels (channels/*, before the rename to realtime)";

// ---- Sources a test server offers ----------------------------------------------------------------

export interface StateSource {
  id: string;
  title: string;
  /** Sends the complete current state now, and again whenever the test wants the host to have it. */
  observe: (send: (text: string) => void) => () => void;
  /** The person's input on the live connection. */
  onInput?: (payload: unknown) => void;
}
export interface VideoSource {
  id: string;
  title: string;
  /** Pushes encoded VP8 frames. */
  watch: (send: (frame: Buffer, timestamp90k: number) => void) => () => void;
}
export interface AudioSource {
  id: string;
  title: string;
  /** Receives G.711 mu-law audio from the host; may answer with observations at any time. */
  listen: (send: (text: string) => void) => { audio: (mulaw: Buffer) => void; close: () => void };
}

const observation = (seq: number, text: string) =>
  JSON.stringify({ kind: "observation", seq, content: [{ type: "text", text }] });

function observationText(message: unknown): string | undefined {
  const body = message as { kind?: string; content?: Array<{ type: string; text?: string }> };
  return body?.kind === "observation" ? (body.content ?? []).map((block) => block.text ?? "").join("\n") : undefined;
}

export async function startRealtimeServer(sources: {
  state?: StateSource[]; video?: VideoSource[]; audio?: AudioSource[];
}): Promise<{ port: number; close: () => Promise<void> }> {
  const registry = new ChannelRegistry();

  for (const source of sources.state ?? []) {
    const stops = new Map<string, () => void>();
    registry.registerWebSocketChannel(
      { id: source.id, title: source.title, direction: "bidirectional", media: ["data"] },
      {
        onConnect: ({ sessionId, send }) => {
          let seq = 0;
          stops.set(sessionId, source.observe((text) => send(JSON.parse(observation(++seq, text)))));
        },
        onMessage: (_context, message) => {
          const body = message as { kind?: string; payload?: unknown };
          if (body.kind === "app") source.onInput?.(body.payload);
        },
        onClose: ({ sessionId }) => { stops.get(sessionId)?.(); stops.delete(sessionId); },
      },
    );
  }

  for (const source of sources.video ?? []) {
    registry.registerWebRTCChannel(
      { id: source.id, title: source.title, direction: "server-to-host", media: ["video"] },
      { onOpen: async ({ offerSdp }) => {
        const peer = new RTCPeerConnection({ codecs: { video: [useVP8()] }, iceServers: [] });
        const track = new MediaStreamTrack({ kind: "video" });
        peer.addTransceiver(track, { direction: "sendonly" });
        let sequence = 0;
        const stop = source.watch((frame, timestamp) => {
          for (const packet of vp8Packets(frame, timestamp)) {
            packet.header.sequenceNumber = sequence = (sequence + 1) & 0xffff;
            track.writeRtp(packet);
          }
        });
        return { answerSdp: await answer(peer, offerSdp), onClose: async () => { stop(); await peer.close(); } };
      } },
    );
  }

  for (const source of sources.audio ?? []) {
    registry.registerWebRTCChannel(
      { id: source.id, title: source.title, direction: "bidirectional", media: ["audio", "data"] },
      { onOpen: async ({ offerSdp }) => {
        const peer = new RTCPeerConnection({ codecs: { audio: [usePCMU()] }, iceServers: [] });
        let data: RTCDataChannel | undefined;
        let seq = 0;
        const session = source.listen((text) => data?.send(observation(++seq, text)));
        peer.onDataChannel.subscribe((channel) => { data = channel; });
        peer.addTransceiver("audio", { direction: "recvonly" })
          .onTrack.subscribe((track) => track.onReceiveRtp.subscribe((rtp) => session.audio(rtp.payload)));
        return { answerSdp: await answer(peer, offerSdp), onClose: async () => { session.close(); await peer.close(); } };
      } },
    );
  }

  // The package prints its own start-up lines; the harness has its own output.
  const log = console.log;
  console.log = () => {};
  const running = await startRealtimeMcpServer({
    name: "evidence-realtime", port: 0, host: "127.0.0.1", registry,
    createMcpServer: () => new McpServer(
      { name: "evidence-realtime", version: "0.1.0" }, { extensions: [registry.createServerExtension()] },
    ),
  }).finally(() => { console.log = log; });
  return {
    port: (running.httpServer.address() as AddressInfo).port,
    close: async () => { running.httpServer.closeAllConnections(); await running.close(); },
  };
}

// ---- Host side -----------------------------------------------------------------------------------

export interface StateConnection {
  /** The person's input. Resolves nothing: a live connection has no reply. */
  input: (payload: unknown) => void;
  close: () => Promise<void>;
}

export async function openState(
  url: string, sourceId: string, onObservation: (text: string) => void, onClose?: () => void,
): Promise<StateConnection> {
  const client = await connect(url, [createChannelsClientExtension()]);
  const session = await openWebSocketChannelSession(client, sourceId, { WebSocketCtor: listenEarly(onObservation) as never });
  let closing = false;
  session.onStateChange((state) => {
    if (closing || (state !== "closed" && state !== "error")) return;
    closing = true;
    onClose?.();
  });
  return {
    input: (payload) => session.send({ kind: "app", payload }),
    close: async () => { closing = true; await session.close(); await client.close(); },
  };
}

/**
 * The package's session only takes listeners after the socket opens, so the first observation can
 * be lost. Reading it straight from the socket avoids counting that as a protocol limit.
 */
function listenEarly(onObservation: (text: string) => void) {
  return class extends WebSocket {
    constructor(url: string) {
      super(url);
      this.on("message", (raw) => {
        const text = observationText(JSON.parse(raw.toString()));
        if (text !== undefined) onObservation(text);
      });
    }
  };
}

export interface MediaStats { packets: number; lost: number; wireBytes: number }
/** IPv4, UDP and SRTP authentication tag. */
const PACKET_OVERHEAD = 20 + 8 + 10;

export interface VideoFrame { data: Buffer; keyframe: boolean; at: number }

export async function listVideoSources(url: string): Promise<Array<{ id: string; title: string }>> {
  const client = await connect(url, [createChannelsClientExtension()]);
  try {
    return (await listChannels(client)).filter((source) => source.media.includes("video"));
  } finally {
    await client.close();
  }
}

export async function openVideo(
  url: string, sourceId: string, onFrame: (frame: VideoFrame) => void,
): Promise<{ stats: MediaStats; close: () => Promise<void> }> {
  const client = await connect(url, [createChannelsClientExtension()]);
  const stats: MediaStats = { packets: 0, lost: 0, wireBytes: 0 };
  const peer = new RTCPeerConnection({ codecs: { video: [useVP8()] }, iceServers: [] });
  // The demo servers start sending only once a data channel is open.
  peer.createDataChannel("mcp-control");
  const parts = new FrameAssembler(onFrame);
  peer.addTransceiver("video", { direction: "recvonly" }).onTrack.subscribe((track) => {
    track.onReceiveRtp.subscribe((rtp) => {
      stats.packets += 1;
      stats.wireBytes += rtp.header.serializeSize + rtp.payload.length + PACKET_OVERHEAD;
      stats.lost += parts.add(rtp);
    });
  });
  await negotiate(client, peer, sourceId);
  return { stats, close: async () => { await peer.close(); await client.close(); } };
}

export async function openAudio(
  url: string, sourceId: string, onObservation: (text: string) => void,
): Promise<{ stats: MediaStats; send: (mulaw: Buffer) => void; close: () => Promise<void> }> {
  const client = await connect(url, [createChannelsClientExtension()]);
  const stats: MediaStats = { packets: 0, lost: 0, wireBytes: 0 };
  const peer = new RTCPeerConnection({ codecs: { audio: [usePCMU()] }, iceServers: [] });
  const track = new MediaStreamTrack({ kind: "audio" });
  peer.addTransceiver(track, { direction: "sendonly" });
  const data = peer.createDataChannel("mcp-realtime");
  data.onMessage.subscribe((raw) => {
    const text = observationText(JSON.parse(raw.toString()));
    if (text !== undefined) onObservation(text);
  });
  await negotiate(client, peer, sourceId);
  if (data.readyState !== "open") {
    await new Promise<void>((resolve) => data.stateChange.subscribe((state) => { if (state === "open") resolve(); }));
  }
  let sequence = 0;
  let timestamp = 0;
  return {
    stats,
    send: (mulaw) => {
      const header = new RtpHeader({ sequenceNumber: sequence, timestamp, payloadType: 0 });
      sequence = (sequence + 1) & 0xffff;
      timestamp += mulaw.length;
      stats.packets += 1;
      stats.wireBytes += header.serializeSize + mulaw.length + PACKET_OVERHEAD;
      track.writeRtp(new RtpPacket(header, mulaw));
    },
    close: async () => { await peer.close(); await client.close(); },
  };
}

// ---- WebRTC details ------------------------------------------------------------------------------

async function answer(peer: RTCPeerConnection, offer: string): Promise<string> {
  await peer.setRemoteDescription({ type: "offer", sdp: offer });
  await peer.setLocalDescription(await peer.createAnswer());
  return peer.localDescription!.sdp;
}

async function negotiate(client: Client, peer: RTCPeerConnection, sourceId: string): Promise<void> {
  const connected = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WebRTC did not connect within 15 seconds")), 15_000);
    peer.connectionStateChange.subscribe((state) => {
      if (state === "connected") { clearTimeout(timer); resolve(); }
      if (state === "failed") { clearTimeout(timer); reject(new Error("WebRTC connection failed")); }
    });
  });
  connected.catch(() => {});
  await peer.setLocalDescription(await peer.createOffer());
  const opened = await openChannel(client, {
    channelId: sourceId, transport: "webrtc", offerSdp: peer.localDescription!.sdp, dataChannelLabel: "mcp-control",
  });
  if (opened.transport !== "webrtc") throw new Error("The server did not answer with WebRTC");
  await peer.setRemoteDescription({ type: "answer", sdp: opened.answerSdp });
  await connected;
}

function* vp8Packets(frame: Buffer, timestamp: number): Generator<RtpPacket> {
  const size = 1150;
  for (let offset = 0; offset < frame.length; offset += size) {
    const header = new RtpHeader({ timestamp, marker: offset + size >= frame.length, payloadType: 96 });
    // One-byte VP8 payload descriptor: only the first packet of a frame starts a partition.
    yield new RtpPacket(header, Buffer.concat([Buffer.from([offset === 0 ? 0x10 : 0]), frame.subarray(offset, offset + size)]));
  }
}

/** Joins packets into frames. A frame with a missing packet is dropped, and the loss counted. */
class FrameAssembler {
  private parts: Buffer[] = [];
  private expected: number | undefined;
  private broken = true;
  private keyframe = false;
  constructor(private readonly onFrame: (frame: VideoFrame) => void) {}

  add(rtp: RtpPacket): number {
    const sequence = rtp.header.sequenceNumber;
    const lost = this.expected === undefined ? 0 : (sequence - this.expected) & 0xffff;
    this.expected = (sequence + 1) & 0xffff;
    if (lost) this.broken = true;
    const vp8 = Vp8RtpPayload.deSerialize(rtp.payload);
    if (vp8.isPartitionHead && vp8.pid === 0) {
      this.parts = [];
      this.broken = false;
      this.keyframe = vp8.isKeyframe;
    }
    this.parts.push(vp8.payload);
    if (rtp.header.marker) {
      if (!this.broken) this.onFrame({ data: Buffer.concat(this.parts), keyframe: this.keyframe, at: now() });
      this.broken = true;
    }
    return lost < 0x8000 ? lost : 0;
  }
}
