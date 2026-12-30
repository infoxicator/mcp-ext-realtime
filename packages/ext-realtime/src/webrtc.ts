import { setTimeout as delay } from "node:timers/promises";
import type { RTCDataChannel, RTCPeerConnection } from "werift";
import type { Link, ServerConnection } from "./connection.js";
import { resolveServerWebRtcConfig, sanitizeSdpForRemoteTurn, waitForWeriftIceGathering } from "./ice.js";
import { DATA_CHANNEL_LABEL } from "./protocol.js";

const CONNECT_TIMEOUT_MS = 15_000;
/** The most that Chrome sends in one message. `werift` takes messages of any size, but tells hosts to stop at 64 KB. */
const MAX_MESSAGE_BYTES = 262_144;

/**
 * Answers a host's offer. The connection follows the peer: it opens with the host's data channel and
 * closes as soon as either is gone. `onPeer` adds the source's tracks, or listens for the host's.
 */
export async function answerOffer(options: {
  offer: string;
  createConnection: (link: Link) => ServerConnection;
  onPeer?: (connection: ServerConnection, peer: RTCPeerConnection) => void | Promise<void>;
}): Promise<{ answer: string; connection: ServerConnection }> {
  // Loaded on demand so that servers with only WebSocket sources need no WebRTC stack.
  const { RTCPeerConnection, useOPUS, useVP8 } = await import("werift");
  const { clientIceServers: _, ...config } = await resolveServerWebRtcConfig();
  const peer = new RTCPeerConnection({
    ...config,
    codecs: { audio: [useOPUS()], video: [useVP8()] },
    bundlePolicy: "max-bundle",
  });
  let dataChannel: RTCDataChannel | undefined;

  const connection = options.createConnection({
    get bufferedAmount() {
      return dataChannel?.bufferedAmount ?? 0;
    },
    send(data) {
      if (dataChannel?.readyState !== "open") return;
      dataChannel.send(typeof data === "string" ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    },
    async close() {
      clearTimeout(connectTimeout);
      for (const { sender, receiver } of peer.getTransceivers()) {
        sender.stop();
        receiver.stop();
      }
      try {
        if (dataChannel?.readyState === "open") {
          await drain(peer, dataChannel);
          const closed = dataChannel.stateChange.watch((state) => state === "closed", 350).catch(() => {});
          dataChannel.close();
          await closed;
        }
      } finally {
        await peer.close();
      }
    },
  });
  const close = () => void connection.close();
  const connectTimeout = setTimeout(close, CONNECT_TIMEOUT_MS);

  peer.onDataChannel.subscribe((opened) => {
    if (opened.label !== DATA_CHANNEL_LABEL || dataChannel) {
      opened.close();
      return;
    }
    dataChannel = opened;
    const start = () => {
      clearTimeout(connectTimeout);
      connection.connected();
    };
    opened.onMessage.subscribe((data) => connection.receive(typeof data === "string" ? data : new Uint8Array(data)));
    opened.stateChange.subscribe((state) => {
      if (state === "open") start();
      if (state === "closing" || state === "closed") close();
    });
    if (opened.readyState === "open") start();
  });
  const onPeerState = (state: string) => {
    if (state === "failed" || state === "disconnected" || state === "closed") close();
  };
  peer.connectionStateChange.subscribe(onPeerState);
  // werift reports a peer that vanished (closed tab, crashed client) only as an ICE state change.
  peer.iceConnectionStateChange.subscribe(onPeerState);

  try {
    await options.onPeer?.(connection, peer);
    const hasTurn = config.iceServers.some((server) => server.urls.startsWith("turn:"));
    await peer.setRemoteDescription({ type: "offer", sdp: sanitizeSdpForRemoteTurn(options.offer, hasTurn) });
    if (!peer.sctpTransport) throw new Error(`The offer must include the "${DATA_CHANNEL_LABEL}" data channel.`);
    await peer.setLocalDescription(await peer.createAnswer());
    if (config.iceServers.length > 0) await waitForWeriftIceGathering(peer, 1500);
    for (const { kind, direction, currentDirection, codecs } of peer.getTransceivers()) {
      const sends = direction === "sendonly" || direction === "sendrecv";
      if (sends && (currentDirection !== direction && currentDirection !== "sendonly" || codecs.length === 0)) {
        throw new Error(`The offer must accept the source's ${kind}.`);
      }
    }
    const answer = peer.localDescription?.sdp;
    if (connection.signal.aborted || !answer) throw new Error("The connection closed before it was answered.");
    return {
      answer: sanitizeSdpForRemoteTurn(answer, hasTurn).replace(/^a=max-message-size:\d+/m, `a=max-message-size:${MAX_MESSAGE_BYTES}`),
      connection,
    };
  } catch (error) {
    await connection.close();
    throw error;
  }
}

/** `werift` closes a data channel without delivering what is still queued, which would lose the reason for the end. */
async function drain(peer: RTCPeerConnection, dataChannel: RTCDataChannel) {
  const deadline = Date.now() + 1_000;
  const sctp = peer.sctpTransport?.sctp as unknown as { outboundQueue: unknown[]; sentQueue: unknown[] } | undefined;
  const waiting = () => dataChannel.bufferedAmount > 0 || sctp && sctp.outboundQueue.length + sctp.sentQueue.length > 0;
  while (dataChannel.readyState === "open" && waiting() && Date.now() < deadline) await delay(5);
}
