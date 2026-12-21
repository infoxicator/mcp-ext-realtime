import { randomUUID } from "node:crypto";
import {
  resolveServerWebRtcConfig,
  sanitizeSdpForRemoteTurn,
  waitForWeriftIceGathering,
  type WebRTCOpenContext,
  type WebRTCOpenResponse,
} from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, RTCPeerConnection, useVP8, type RTCDataChannel } from "werift";
import { getTelemetry, offlineVideo, resolveFeed, type NasaSource } from "./nasa-feeds.js";
import { createRtpForwarder, streamVideo } from "./nasa-video.js";
import {
  clientMessageSchema, CONTROL_LABEL, DEFAULT_FEED, feedIdSchema, feedTitles,
  type FeedId, type SceneState,
} from "./protocol.js";

const subject: Record<FeedId, string> = {
  "iss-earth-orbit": "Earth",
  "nasa-artemis-moon": "Moon",
  "nasa-solar-dynamics": "Sun",
  "custom-live": "Custom feed",
};

export async function openNasa(
  context: WebRTCOpenContext,
  closeSession: () => Promise<void>,
): Promise<WebRTCOpenResponse> {
  const initialFeed = feedIdSchema.parse(context.params.feedId ?? DEFAULT_FEED);
  const label = context.dataChannelLabel ?? CONTROL_LABEL;

  const scene: SceneState = {
    type: "scene:state",
    cameraId: initialFeed,
    cameraName: feedTitles[initialFeed],
    ...offlineVideo,
    videoTitle: "Waiting for video",
    iss: null,
    crew: [],
    crewSource: null,
    bookmarks: [],
    anomaly: null,
    objects: [],
    lastActions: {},
    timestamp: Date.now(),
  };

  const webrtcConfig = await resolveServerWebRtcConfig();
  const peer = new RTCPeerConnection({
    codecs: { video: [useVP8()] },
    iceServers: webrtcConfig.iceServers,
    iceTransportPolicy: webrtcConfig.iceTransportPolicy,
    icePortRange: webrtcConfig.icePortRange,
    iceAdditionalHostAddresses: webrtcConfig.iceAdditionalHostAddresses,
    forceTurnTCP: webrtcConfig.forceTurnTCP,
    bundlePolicy: "max-bundle",
  });
  const track = new MediaStreamTrack({ kind: "video" });
  const transceiver = peer.addTransceiver(track, { direction: "sendonly" });
  const forwardRtp = createRtpForwarder(track);
  let control: RTCDataChannel | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let handshakeTimeout: ReturnType<typeof setTimeout> | undefined;
  let playback: { controller: AbortController; done: Promise<void>; feedId: FeedId } | undefined;
  let closing: Promise<void> | undefined;
  let closed = false;

  const closePeer = async () => {
    try {
      if (control?.readyState === "open") {
        // Give the SCTP stream reset a chance to reach the host before dropping DTLS.
        const acknowledged = control.stateChange.watch((state) => state === "closed", 350).catch(() => {});
        control.close();
        await acknowledged;
      }
    } finally {
      await peer.close();
    }
  };

  const close = () => {
    if (!closed) {
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(handshakeTimeout);
      playback?.controller.abort();
      track.stop();
      closing = Promise.allSettled([closePeer(), playback?.done]).then((results) => {
        for (const result of results) {
          if (result.status === "rejected") console.error("[nasa-video-server] Session cleanup:", result.reason);
        }
      });
    }
    return closing ?? Promise.resolve();
  };

  const end = () => {
    if (closed) return;
    void close().then(closeSession).catch((error) => console.error("[nasa-video-server] Source cleanup:", error));
  };

  const broadcast = () => {
    if (closed || control?.readyState !== "open") return;
    const { iss } = scene;
    scene.objects = scene.source === "fallback" ? [] : [
      subject[scene.cameraId === "custom-live" && scene.source === "nasa-cdn-video" ? DEFAULT_FEED : scene.cameraId],
    ];
    if (iss) {
      scene.objects.push(`ISS Orbit ${Math.round(iss.altitudeKm)} km`, iss.visibility === "daylight" ? "Daylight" : "Eclipsed");
    }
    scene.timestamp = Date.now();
    control.send(JSON.stringify(scene));
  };

  const refreshTelemetry = async (force = false) => {
    const telemetry = await getTelemetry(force);
    if (closed) return;
    const changed = scene.iss !== telemetry.iss || scene.crew !== telemetry.crew;
    Object.assign(scene, telemetry);
    if (changed) broadcast();
  };

  const play = async (feedId: FeedId, signal: AbortSignal, sources: Promise<NasaSource[]>) => {
    for (const source of [...await sources, undefined]) {
      if (signal.aborted) return;
      const writePacket = forwardRtp();
      let started = false;
      try {
        await streamVideo(source, signal, (packet) => {
          if (!started) {
            started = true;
            scene.cameraId = feedId;
            scene.cameraName = feedTitles[feedId];
            scene.source = source?.source ?? offlineVideo.source;
            scene.videoTitle = source?.videoTitle ?? offlineVideo.videoTitle;
            scene.nasaAssetId = source?.nasaAssetId ?? null;
            broadcast();
          }
          writePacket(packet);
        });
      } catch (error) {
        console.error(`[nasa-video-server] ${feedId} (${source?.source ?? "fallback"}):`, (error as Error).message);
      }
    }
    if (!signal.aborted) end();
  };

  const selectFeed = (feedId: FeedId) => {
    if (closed || (playback?.feedId === feedId && scene.source !== "fallback")) return;
    const previous = playback;
    previous?.controller.abort();
    const controller = new AbortController();
    const sources = resolveFeed(feedId);
    const done = Promise.resolve(previous?.done)
      .then(() => play(feedId, controller.signal, sources))
      .catch((error) => {
        console.error("[nasa-video-server] Video pipeline:", error);
        if (!controller.signal.aborted) end();
      });
    playback = { controller, done, feedId };
  };

  const handleMessage = (raw: string | Buffer) => {
    if (closed || raw.length > 4096) return;
    let body: unknown;
    try { body = JSON.parse(raw.toString()); } catch { return; }
    const result = clientMessageSchema.safeParse(body);
    if (!result.success) return;

    const command = result.data;
    const timestamp = Date.now();
    let action: string;
    switch (command.type) {
      case "nasa:select_feed":
        selectFeed(command.feedId);
        action = `Selected ${feedTitles[command.feedId]}`;
        break;
      case "nasa:bookmark":
        scene.bookmarks = [...scene.bookmarks.slice(-9), {
          id: randomUUID(), actor: command.actor, note: command.note,
          timestamp: scene.iss?.timestamp ?? timestamp,
          lat: scene.iss?.latitude ?? null, lon: scene.iss?.longitude ?? null,
        }];
        action = `Bookmarked: ${command.note}`;
        break;
      case "camera:flag":
        scene.anomaly = command.reason;
        action = `Flagged: ${command.reason}`;
        break;
      case "nasa:refresh_telemetry":
        void refreshTelemetry(true);
        action = "Requested ISS telemetry";
        break;
    }
    scene.lastActions[command.actor] = { label: action, timestamp };
    broadcast();
  };

  peer.onDataChannel.subscribe((dataChannel) => {
    if (closed || dataChannel.label !== label || control) {
      dataChannel.close();
      return;
    }
    control = dataChannel;
    const start = () => {
      if (closed || heartbeat) return;
      clearTimeout(handshakeTimeout);
      selectFeed(initialFeed);
      broadcast();
      void refreshTelemetry();
      heartbeat = setInterval(() => {
        broadcast();
        void refreshTelemetry();
      }, 2000);
    };
    dataChannel.onMessage.subscribe(handleMessage);
    dataChannel.stateChange.subscribe((state) => {
      if (state === "open") start();
      if (state === "closed") end();
    });
    if (dataChannel.readyState === "open") start();
  });

  peer.connectionStateChange.subscribe((state) => {
    if (state === "failed" || state === "disconnected" || state === "closed") end();
  });
  // werift reports a peer that vanished (closed tab, crashed client) only as an ICE state change.
  peer.iceConnectionStateChange.subscribe((state) => {
    if (state === "failed" || state === "disconnected" || state === "closed") end();
  });

  // Populate the first scene before the client can issue an immediate bookmark.
  const initialTelemetry = getTelemetry().then((telemetry) => {
    if (!closed) Object.assign(scene, telemetry);
  });

  try {
    const hasTurn = webrtcConfig.iceServers.some((s) => s.urls.startsWith("turn:"));
    const offerSdp = sanitizeSdpForRemoteTurn(context.offerSdp, hasTurn);
    await peer.setRemoteDescription({ type: "offer", sdp: offerSdp });
    if (!transceiver.codecs.some((codec) => codec.mimeType.toLowerCase() === "video/vp8") || !peer.sctpTransport) {
      throw new Error("The WebRTC offer must include VP8 video and a DataChannel.");
    }
    await peer.setLocalDescription(await peer.createAnswer());
    if (webrtcConfig.iceServers.length > 0) {
      await waitForWeriftIceGathering(peer, 1500);
    }
    const rawAnswerSdp = peer.localDescription?.sdp;
    const answerSdp = rawAnswerSdp ? sanitizeSdpForRemoteTurn(rawAnswerSdp, hasTurn) : undefined;
    await initialTelemetry;
    if (closed || !answerSdp || transceiver.currentDirection !== "sendonly") {
      throw new Error("The WebRTC offer must accept outgoing NASA video.");
    }
    handshakeTimeout = setTimeout(end, 15_000);
    return {
      answerSdp,
      iceServers: webrtcConfig.clientIceServers,
      dataChannelLabel: label,
      meta: { id: initialFeed, name: feedTitles[initialFeed], customConfigured: !!process.env.NASA_STREAM_URL },
      onClose: close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
