/**
 * Every call to the realtime package is in this file, so a change of API touches nothing else.
 *
 * The rest of the harness sees sources, observations, frames and audio, in the terms of
 * proposals/realtime/contract.md. This version runs on `@mcp-realtime/ext-realtime`.
 */
import type { AddressInfo } from "node:net";
import {
  connectSource, createRealtimeClientExtension, listSources, type RealtimeConnection,
} from "@mcp-realtime/ext-realtime/client";
import { RealtimeRegistry, startRealtimeMcpServer, type RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import type { Client } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import {
  MediaStreamTrack, RTCPeerConnection, RtpHeader, RtpPacket, useOPUS, useVP8, Vp8RtpPayload,
} from "werift";
import WebSocket from "ws";
import { connect } from "./lib/mcp.js";
import { now } from "./lib/util.js";

export const REALTIME_API = "@mcp-realtime/ext-realtime (realtime/*)";

// ---- Sources a test server offers ----------------------------------------------------------------

/**
 * How a source sends its state. The package paces observations at two a second, as the contract asks.
 * "app" sends the same text as application data with no pacing, to show what the connection itself can
 * do. A host cannot give that to a model without knowing the source, so it is not a design option.
 */
export type Send = "observation" | "app";

export interface StateSource {
  id: string;
  title: string;
  send?: Send;
  /** Sends the complete current state now, and again on every change. */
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
  send?: Send;
  /** Receives 20 ms Opus packets from the host; may answer at any time. */
  listen: (send: (text: string) => void) => (opus: Buffer) => void;
}

/**
 * Live state as the package wants it: described when asked, with a call when it changes. The package also offers it as a
 * subscribed resource. No test here uses that: the subscriptions we compare with are our own, so they do not depend on it.
 */
function liveState(registry: RealtimeRegistry, id: string) {
  let latest: string | undefined;
  return {
    source: { stateResource: `realtime-state://${id}` },
    describeState: () => (latest === undefined ? [] : [{ type: "text" as const, text: latest }]),
    change: (text: string) => { latest = text; registry.stateChanged(id); },
  };
}

/** Gives the text of observations, or of a source that sends its state as application data. */
function onText(connection: RealtimeConnection, listener: (text: string) => void): void {
  connection.onObservation(({ content }) => listener(content.map((block) => (block.type === "text" ? block.text : "")).join("\n")));
  connection.onApp((payload) => { if (typeof payload === "string") listener(payload); });
}

export async function startRealtimeServer(sources: {
  state?: StateSource[]; video?: VideoSource[]; audio?: AudioSource[];
}): Promise<{ port: number; close: () => Promise<void> }> {
  const registry = new RealtimeRegistry();
  const stops = new WeakMap<RealtimeServerConnection, () => void>();
  const onClose = (connection: RealtimeServerConnection) => stops.get(connection)?.();

  const stopStates: Array<() => void> = [];

  for (const source of sources.state ?? []) {
    const state = source.send === "app" ? undefined : liveState(registry, source.id);
    registry.registerSource({
      id: source.id, title: source.title, profiles: ["websocket"], data: state ? ["observations", "app"] : ["app"], ...state?.source,
    }, {
      ...(state && { describeState: state.describeState }),
      onConnect: (connection) => { if (!state) stops.set(connection, source.observe((text) => connection.sendApp(text))); },
      onApp: (_connection, payload) => source.onInput?.(payload),
      onClose,
    });
    if (state) stopStates.push(source.observe(state.change));
  }

  for (const source of sources.video ?? []) {
    registry.registerSource({
      id: source.id, title: source.title, profiles: ["webrtc"], media: [{ kind: "video", direction: "server-to-host" }],
    }, {
      onPeer: (connection, peer) => {
        const track = new MediaStreamTrack({ kind: "video" });
        peer.addTransceiver(track, { direction: "sendonly" });
        let sequence = 0;
        stops.set(connection, source.watch((frame, timestamp) => {
          for (const packet of vp8Packets(frame, timestamp)) {
            packet.header.sequenceNumber = sequence = (sequence + 1) & 0xffff;
            track.writeRtp(packet);
          }
        }));
      },
      onClose,
    });
  }

  for (const source of sources.audio ?? []) {
    const state = source.send === "app" ? undefined : liveState(registry, source.id);
    registry.registerSource({
      id: source.id, title: source.title, profiles: ["webrtc"], data: state ? ["observations", "app"] : ["app"], ...state?.source,
      media: [{ kind: "audio", direction: "host-to-server" }],
    }, {
      ...(state && { describeState: state.describeState }),
      onPeer: (connection, peer) => {
        const hear = source.listen(state ? state.change : (text) => connection.sendApp(text));
        peer.onTrack.subscribe((track) => track.onReceiveRtp.subscribe((rtp) => hear(rtp.payload)));
      },
    });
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
    close: async () => { for (const stop of stopStates) stop(); running.httpServer.closeAllConnections(); await running.close(); },
  };
}

// ---- Host side -----------------------------------------------------------------------------------

/** Lists the server's sources, as a host does, and connects to one. */
async function open(url: string, wanted: string | ((source: Awaited<ReturnType<typeof listSources>>[number]) => boolean), work: (client: Client, source: Awaited<ReturnType<typeof listSources>>[number]) => Promise<RealtimeConnection>) {
  const client = await connect(url, [createRealtimeClientExtension()]);
  try {
    const source = (await listSources(client)).find((item) => (typeof wanted === "string" ? item.id === wanted : wanted(item)));
    if (!source) throw new Error(typeof wanted === "string" ? `The server has no source "${wanted}"` : "The server has no such source");
    const connection = await work(client, source);
    return { connection, close: async () => { await connection.close(); await client.close(); } };
  } catch (error) {
    await client.close();
    throw error;
  }
}

export interface StateConnection {
  /** The person's input. Resolves nothing: a live connection has no reply. */
  input: (payload: unknown) => void;
  close: () => Promise<void>;
}

export async function openState(
  url: string, sourceId: string, listener: (text: string) => void, onClose?: () => void,
): Promise<StateConnection> {
  const { connection, close } = await open(url, sourceId, (client, source) => connectSource(client, source, { WebSocket: WebSocket as never }));
  onText(connection, listener);
  let closing = false;
  connection.onStateChange((state) => { if (state === "closed" && !closing) onClose?.(); });
  return { input: (payload) => connection.sendApp(payload), close: () => { closing = true; return close(); } };
}

export interface MediaStats { packets: number; lost: number; wireBytes: number }
/** IPv4, UDP and SRTP authentication tag. */
const PACKET_OVERHEAD = 20 + 8 + 10;
export const createPeer = () => new RTCPeerConnection({ bundlePolicy: "max-bundle", codecs: { audio: [useOPUS()], video: [useVP8()] } });

export interface VideoFrame { data: Buffer; keyframe: boolean; at: number }

export async function listVideoSources(url: string): Promise<Array<{ id: string; title: string }>> {
  const client = await connect(url, [createRealtimeClientExtension()]);
  try {
    return (await listSources(client)).filter((source) => source.media?.some(({ kind }) => kind === "video"));
  } finally {
    await client.close();
  }
}

export async function openVideo(
  url: string, sourceId: string, onFrame: (frame: VideoFrame) => void,
): Promise<{ stats: MediaStats; close: () => Promise<void> }> {
  const stats: MediaStats = { packets: 0, lost: 0, wireBytes: 0 };
  const parts = new FrameAssembler(onFrame);
  const { close } = await open(url, sourceId, (client, source) => connectSource(client, source, {
    createPeer: () => {
      const peer = createPeer();
      peer.onTrack.subscribe((track) => track.onReceiveRtp.subscribe((rtp) => {
        stats.packets += 1;
        stats.wireBytes += rtp.header.serializeSize + rtp.payload.length + PACKET_OVERHEAD;
        stats.lost += parts.add(rtp);
      }));
      return peer as never;
    },
  }));
  return { stats, close };
}

/** Finds the source by its ID or, for a host that knows none, by what it accepts. */
export async function openAudio(
  url: string, sourceId: string, listener: (text: string) => void, findBy: "id" | "kind" = "id",
): Promise<{ stats: MediaStats; send: (opus: Buffer) => void; close: () => Promise<void> }> {
  const stats: MediaStats = { packets: 0, lost: 0, wireBytes: 0 };
  const track = new MediaStreamTrack({ kind: "audio" });
  const wanted = findBy === "id" ? sourceId : ({ media }: { media?: Array<{ kind: string; direction: string }> }) =>
    media?.some((item) => item.kind === "audio" && item.direction === "host-to-server") ?? false;
  const { connection, close } = await open(url, wanted, (client, source) =>
    connectSource(client, source, { createPeer: () => createPeer() as never, tracks: [track as never] }));
  onText(connection, listener);
  let sequence = 0;
  let timestamp = 0;
  return {
    stats, close,
    send: (opus) => {
      const header = new RtpHeader({ sequenceNumber: sequence, timestamp, payloadType: 96 });
      sequence = (sequence + 1) & 0xffff;
      timestamp += 960; // 20 ms on Opus's 48 kHz clock
      stats.packets += 1;
      stats.wireBytes += header.serializeSize + opus.length + PACKET_OVERHEAD;
      track.writeRtp(new RtpPacket(header, opus));
    },
  };
}

// ---- WebRTC details ------------------------------------------------------------------------------

export function* vp8Packets(frame: Buffer, timestamp: number): Generator<RtpPacket> {
  const size = 1150;
  for (let offset = 0; offset < frame.length; offset += size) {
    const header = new RtpHeader({ timestamp, marker: offset + size >= frame.length, payloadType: 96 });
    // One-byte VP8 payload descriptor: only the first packet of a frame starts a partition.
    yield new RtpPacket(header, Buffer.concat([Buffer.from([offset === 0 ? 0x10 : 0]), frame.subarray(offset, offset + size)]));
  }
}

/** Joins packets into frames. A frame with a missing packet is dropped, and the loss counted. */
export class FrameAssembler {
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
