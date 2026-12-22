/**
 * Realtime over libwebrtc, the WebRTC stack in Chrome, for tests on poor networks.
 *
 * The package's server answers offers with werift, which has no congestion control or jitter buffer worth
 * testing. So this file serves the same `realtime/*` methods from proposals/realtime/contract.md with
 * libwebrtc. The host side is the package's own client, unchanged. The same peers also serve an App's
 * private connection, so that arm differs only in who opens it.
 */
import type { Client } from "@modelcontextprotocol/client";
import { connectSource, createRealtimeClientExtension, listSources } from "@mcp-realtime/ext-realtime/client";
import {
  DATA_CHANNEL_LABEL, REALTIME_EXTENSION_ID, REALTIME_METHODS, RealtimeCloseParamsSchema, RealtimeCloseResultSchema,
  RealtimeListParamsSchema, RealtimeListResultSchema, RealtimeOpenParamsSchema, RealtimeOpenResultSchema, type RealtimeSource,
} from "@mcp-realtime/ext-realtime/protocol";
import type { ServerExtension } from "@modelcontextprotocol/server";
import wrtc from "@roamhq/wrtc";
import { connect } from "./lib/mcp.js";

const { RTCPeerConnection, MediaStream, nonstandard } = wrtc;
export const { RTCAudioSource, RTCAudioSink, RTCVideoSource, RTCVideoSink } = nonstandard;

/** What a source does with a new connection. Returns what to do with the host's messages, and how to stop. */
export type OnPeer = (peer: PeerLink) => { onMessage?: (payload: any) => void; close: () => void };
export interface PeerLink {
  addTrack: (track: unknown, maxKbit?: number) => void;
  onTrack: (listener: (track: any) => void) => void;
  send: (payload: unknown) => void;
  stats: () => Promise<any[]>;
}

async function gathered(peer: any): Promise<void> {
  if (peer.iceGatheringState === "complete") return;
  await new Promise<void>((resolve) => {
    peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === "complete") resolve(); };
  });
}

/** Answers an offer. `wrap` is the only difference between realtime's messages and an App's own. */
export async function answerPeer(offer: string, onPeer: OnPeer, wrap: (payload: unknown) => unknown): Promise<{ answer: string; close: () => void }> {
  const peer = new RTCPeerConnection({ bundlePolicy: "max-bundle" });
  let channel: any;
  const stream = new MediaStream();
  const limits = new Map<any, number>();
  const handlers = onPeer({
    addTrack: (track, maxKbit) => { const sender = peer.addTrack(track, stream); if (maxKbit) limits.set(sender, maxKbit); },
    onTrack: (listener) => { peer.ontrack = ({ track }: any) => listener(track); },
    send: (payload) => { if (channel?.readyState === "open") channel.send(JSON.stringify(wrap(payload))); },
    stats: async () => { const all: any[] = []; (await peer.getStats()).forEach((entry: any) => all.push(entry)); return all; },
  });
  let closed = false;
  const close = () => { if (closed) return; closed = true; handlers.close(); peer.close(); };
  peer.onconnectionstatechange = () => { if (["failed", "closed"].includes(peer.connectionState)) close(); };
  peer.ondatachannel = ({ channel: opened }: any) => {
    channel = opened;
    opened.onmessage = ({ data }: any) => handlers.onMessage?.(JSON.parse(data).payload);
    opened.onclose = close;
  };
  await peer.setRemoteDescription({ type: "offer", sdp: offer });
  await peer.setLocalDescription(await peer.createAnswer());
  for (const [sender, kbit] of limits) {
    const parameters = sender.getParameters();
    for (const encoding of parameters.encodings) encoding.maxBitrate = kbit * 1000;
    await sender.setParameters(parameters);
  }
  await gathered(peer);
  return { answer: peer.localDescription.sdp, close };
}

export function realtimeOnLibwebrtc(sources: Array<{ source: RealtimeSource; onPeer: OnPeer }>): { extension: () => ServerExtension; closeAll: () => void } {
  const open = new Map<string, () => void>();
  return {
    closeAll: () => { for (const close of open.values()) close(); open.clear(); },
    extension: () => ({
      id: REALTIME_EXTENSION_ID,
      setup: (ctx) => {
        ctx.setRequestHandler(REALTIME_METHODS.LIST, { params: RealtimeListParamsSchema, result: RealtimeListResultSchema },
          async () => ({ sources: sources.map(({ source }) => source) }));
        ctx.setRequestHandler(REALTIME_METHODS.OPEN, { params: RealtimeOpenParamsSchema, result: RealtimeOpenResultSchema }, async (params) => {
          const found = sources.find(({ source }) => source.id === params.sourceId);
          if (!found || params.profile !== "webrtc") throw new Error("Unknown source");
          const { answer, close } = await answerPeer(params.offer, found.onPeer, (payload) => ({ kind: "app", payload }));
          const connectionId = `rt_${Math.random().toString(16).slice(2)}`;
          open.set(connectionId, close);
          return { connectionId, profile: "webrtc" as const, answer };
        });
        ctx.setRequestHandler(REALTIME_METHODS.CLOSE, { params: RealtimeCloseParamsSchema, result: RealtimeCloseResultSchema }, async ({ connectionId }) => {
          open.get(connectionId)?.();
          open.delete(connectionId);
          return {};
        });
      },
    }),
  };
}

export interface HostLink { send: (payload: unknown) => void; reconnects: () => number; stats: () => Promise<any[]>; close: () => Promise<void> }
export interface HostOptions { tracks?: unknown[]; onTrack?: (track: any) => void; onMessage?: (payload: any) => void }

/** Lists the server's sources and connects. If the connection ends, it opens the source again, as the contract asks. */
export async function openRealtime(url: string, kind: "audio" | "video", options: HostOptions): Promise<HostLink> {
  const client = await connect(url, [createRealtimeClientExtension()]);
  const source = (await listSources(client)).find(({ media }) => media?.some((item) => item.kind === kind))!;
  let closing = false;
  let reconnects = 0;
  let peer: any;
  const start = async () => {
    const connection = await connectSource(client, source, {
      createPeer: (config) => (peer = new RTCPeerConnection(config)), tracks: options.tracks as never,
    });
    connection.onApp((payload) => options.onMessage?.(payload));
    connection.onMediaStream((stream) => { for (const track of stream.getTracks()) options.onTrack?.(track); });
    connection.onStateChange((state) => { if (state === "closed" && !closing) { reconnects += 1; void again(); } });
    return connection;
  };
  let current = await start();
  const again = async () => {
    while (!closing) {
      try { current = await start(); return; } catch { await new Promise((resolve) => setTimeout(resolve, 250)); }
    }
  };
  return {
    send: (payload) => { if (current.state === "open") current.sendApp(payload); },
    reconnects: () => reconnects,
    stats: async () => { const all: any[] = []; (await peer.getStats()).forEach((entry: any) => all.push(entry)); return all; },
    close: async () => { closing = true; await current.close(); await client.close(); },
  };
}

/** An App's private WebRTC connection. `signal` is an ordinary tool that only the App calls. */
export async function openAppPeer(client: Client, signal: string, options: HostOptions): Promise<HostLink> {
  const peer = new RTCPeerConnection({ bundlePolicy: "max-bundle" });
  peer.addTransceiver("video", { direction: "recvonly" });
  peer.ontrack = ({ track }: any) => options.onTrack?.(track);
  const channel = peer.createDataChannel(DATA_CHANNEL_LABEL);
  channel.onmessage = ({ data }: any) => options.onMessage?.(JSON.parse(data).payload);
  await peer.setLocalDescription(await peer.createOffer());
  await gathered(peer);
  const result = await client.callTool({ name: signal, arguments: { offer: peer.localDescription.sdp } });
  const opened = new Promise<void>((resolve) => { channel.onopen = () => resolve(); });
  await peer.setRemoteDescription({ type: "answer", sdp: (result.structuredContent as { answer: string }).answer });
  await opened;
  return {
    send: (payload) => { if (channel.readyState === "open") channel.send(JSON.stringify({ payload })); },
    reconnects: () => 0,
    stats: async () => { const all: any[] = []; (await peer.getStats()).forEach((entry: any) => all.push(entry)); return all; },
    close: async () => { peer.close(); await client.close(); },
  };
}
