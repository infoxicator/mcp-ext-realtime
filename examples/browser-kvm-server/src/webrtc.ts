import {
  resolveServerWebRtcConfig, waitForWeriftIceGathering, type WebRTCOpenContext, type WebRTCOpenResponse,
} from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, RTCPeerConnection, useVP8, type RTCDataChannel } from "werift";
import { CONTROL_LABEL } from "./protocol.js";
import { BrowserSession } from "./session.js";

export async function openBrowserWebRtc(
  context: WebRTCOpenContext,
  startUrl: string,
  closeSession: () => Promise<unknown>,
): Promise<WebRTCOpenResponse & { browser: BrowserSession }> {
  const config = await resolveServerWebRtcConfig();
  const peer = new RTCPeerConnection({
    codecs: { video: [useVP8()] },
    iceServers: config.iceServers,
    iceTransportPolicy: config.iceTransportPolicy,
    icePortRange: config.icePortRange,
    iceAdditionalHostAddresses: config.iceAdditionalHostAddresses,
    forceTurnTCP: config.forceTurnTCP,
    bundlePolicy: "max-bundle",
  });
  const track = new MediaStreamTrack({ kind: "video" });
  const transceiver = peer.addTransceiver(track, { direction: "sendonly" });
  const label = context.dataChannelLabel ?? CONTROL_LABEL;
  let control: RTCDataChannel | undefined;
  let handshakeTimeout: ReturnType<typeof setTimeout> | undefined;
  let closing: Promise<void> | undefined;
  let closed = false;

  const browser = new BrowserSession(context.connectionId, startUrl, (message) => {
    if (!closed && control?.readyState === "open") control.send(JSON.stringify(message));
  }, (packet) => {
    if (!closed) track.writeRtp(packet);
  });

  function close() {
    if (!closed) {
      closed = true;
      clearTimeout(handshakeTimeout);
      track.stop();
      closing = Promise.allSettled([browser.stop(), peer.close()]).then((results) => {
        for (const result of results) {
          if (result.status === "rejected") console.error("[browser-kvm-server] Cleanup:", result.reason);
        }
      });
    }
    return closing ?? Promise.resolve();
  }

  function disconnected() {
    if (!closed) void close().then(closeSession).catch((error) => console.error("[browser-kvm-server] Source cleanup:", error));
  }

  peer.onDataChannel.subscribe((dataChannel) => {
    if (closed || dataChannel.label !== label || control) {
      dataChannel.close();
      return;
    }
    control = dataChannel;
    const start = () => {
      if (closed) return;
      clearTimeout(handshakeTimeout);
      browser.start();
    };
    dataChannel.onMessage.subscribe((message) => browser.receive(message));
    dataChannel.stateChange.subscribe((state) => {
      if (state === "open") start();
      if (state === "closed") disconnected();
    });
    if (dataChannel.readyState === "open") start();
  });
  peer.connectionStateChange.subscribe((state) => {
    if (state === "failed" || state === "disconnected" || state === "closed") disconnected();
  });
  // werift reports a peer that vanished (closed tab, crashed client) only as an ICE state change.
  peer.iceConnectionStateChange.subscribe((state) => {
    if (state === "failed" || state === "disconnected" || state === "closed") disconnected();
  });

  try {
    await peer.setRemoteDescription({ type: "offer", sdp: context.offerSdp });
    if (!transceiver.codecs.some((codec) => codec.mimeType.toLowerCase() === "video/vp8") || !peer.sctpTransport) {
      throw new Error("The WebRTC offer must include VP8 video and a DataChannel.");
    }
    await peer.setLocalDescription(await peer.createAnswer());
    if (config.iceServers.length > 0) await waitForWeriftIceGathering(peer, 1500);
    const answerSdp = peer.localDescription?.sdp;
    if (closed || !answerSdp || transceiver.currentDirection !== "sendonly") {
      throw new Error("The WebRTC offer must accept outgoing browser video.");
    }
    if (control?.readyState !== "open") handshakeTimeout = setTimeout(disconnected, 15_000);
    return { browser, answerSdp, iceServers: config.clientIceServers, dataChannelLabel: label, onClose: close };
  } catch (error) {
    await close();
    throw error;
  }
}
