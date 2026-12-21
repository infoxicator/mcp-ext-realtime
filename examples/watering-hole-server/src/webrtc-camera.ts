import { randomUUID } from "node:crypto";
import {
  resolveServerWebRtcConfig,
  sanitizeSdpForRemoteTurn,
  waitForWeriftIceGathering,
  type WebRTCOpenContext,
  type WebRTCOpenResponse,
} from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, RTCPeerConnection, useVP8, type RTCDataChannel } from "werift";
import { archiveNetworkUnavailable, resolveFeed, type VideoSource } from "./feeds.js";
import {
  cameraIdSchema, cameras, clientMessageSchema, commands, CONTROL_LABEL, DEFAULT_CAMERA, logEvent,
  type CameraId, type SceneState, type serverMessageSchema,
} from "./protocol.js";
import { getTelemetry } from "./telemetry.js";
import { createRtpForwarder, streamVideo } from "./video.js";
import type { z } from "zod";

export async function openCamera(
  context: WebRTCOpenContext,
  closeSession: () => Promise<void>,
): Promise<WebRTCOpenResponse> {
  const initialCamera = cameraIdSchema.parse(context.params.cameraId ?? DEFAULT_CAMERA);
  const label = context.dataChannelLabel ?? CONTROL_LABEL;
  const scene: SceneState = {
    type: "scene:state", cameraId: initialCamera, cameraName: cameras[initialCamera].name,
    location: cameras[initialCamera].location, source: "loading", videoTitle: null, credit: null,
    telemetry: null, activity: [], timestamp: Date.now(),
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
  let playback: { controller: AbortController; done: Promise<void> } | undefined;
  let closing: Promise<void> | undefined;
  let closed = false;

  async function closePeer() {
    try {
      if (control?.readyState === "open") {
        const acknowledged = control.stateChange.watch((state) => state === "closed", 350).catch(() => {});
        control.close();
        await acknowledged;
      }
    } finally {
      await peer.close();
    }
  }

  function close() {
    if (!closed) {
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(handshakeTimeout);
      playback?.controller.abort();
      track.stop();
      closing = Promise.allSettled([closePeer(), playback?.done]).then((results) => {
        for (const result of results) {
          if (result.status === "rejected") console.error("[watering-hole-server] Session cleanup:", result.reason);
        }
      });
    }
    return closing ?? Promise.resolve();
  }

  function end() {
    if (closed) return;
    void close().then(closeSession).catch((error) => console.error("[watering-hole-server] Source cleanup:", error));
  }

  function send(message: z.infer<typeof serverMessageSchema>) {
    if (!closed && control?.readyState === "open") control.send(JSON.stringify(message));
  }

  function sendScene() {
    scene.timestamp = Date.now();
    send(scene);
  }

  let refreshing = false;
  async function refreshTelemetry() {
    if (refreshing) return;
    refreshing = true;
    try {
      const telemetry = await getTelemetry();
      if (closed) return;
      scene.telemetry = telemetry;
      send({ type: "telemetry:update", telemetry });
    } catch (error) {
      console.error("[watering-hole-server] Telemetry:", error);
    } finally {
      refreshing = false;
    }
  }

  async function play(cameraId: CameraId, signal: AbortSignal) {
    async function trySource(source?: VideoSource) {
      if (signal.aborted) return;
      const writePacket = forwardRtp();
      let started = false;
      try {
        await streamVideo(source, signal, (packet) => {
          if (!started) {
            started = true;
            scene.source = source?.source ?? "fallback";
            scene.videoTitle = source?.videoTitle ?? "Offline test pattern";
            scene.location = source?.location ?? cameras[cameraId].location;
            scene.credit = source?.credit ?? null;
            sendScene();
          }
          writePacket(packet);
        });
      } catch (error) {
        console.error(`[watering-hole-server] ${cameraId} (${source?.source ?? "fallback"}):`, (error as Error).message);
      }
    }

    for await (const source of resolveFeed(cameraId, signal)) {
      await trySource(source);
    }
    if (!signal.aborted && await archiveNetworkUnavailable(cameraId, signal)) {
      await trySource();
    }
    if (!signal.aborted) {
      scene.source = "unavailable";
      scene.videoTitle = null;
      scene.credit = null;
      sendScene();
    }
  }

  function selectCamera(cameraId: CameraId) {
    if (closed) return;
    const previous = playback;
    previous?.controller.abort();
    const controller = new AbortController();
    Object.assign(scene, {
      cameraId, cameraName: cameras[cameraId].name, location: cameras[cameraId].location,
      source: "loading", videoTitle: null, credit: null,
    });
    sendScene();

    // Wait for the previous FFmpeg child to exit before sending from another source.
    const done = Promise.resolve(previous?.done).then(() => {
      if (!controller.signal.aborted) return play(cameraId, controller.signal);
    }).catch((error) => {
      console.error("[watering-hole-server] Video pipeline:", error);
      if (!controller.signal.aborted) {
        scene.source = "unavailable";
        sendScene();
      }
    });
    playback = { controller, done };
  }

  function handleMessage(raw: string | Buffer) {
    if (closed || raw.length > 4096) return;
    let payload: unknown;
    try { payload = JSON.parse(raw.toString()); } catch { return; }
    const result = clientMessageSchema.safeParse(payload);
    if (!result.success) return;

    const command = result.data;
    if (command.type === commands.select) {
      if (command.cameraId !== scene.cameraId || scene.source === "unavailable" || scene.source === "fallback") {
        selectCamera(command.cameraId);
      }
      return;
    }

    const event = {
      type: command.type === commands.bookmark ? "bookmark:added" : logEvent,
      entry: {
        id: randomUUID(), actor: command.actor, cameraId: scene.cameraId,
        note: command.type === commands.bookmark ? command.note : command.species + (command.note ? ` · ${command.note}` : ""),
        timestamp: Date.now(),
      },
    } as const;
    scene.activity = [...scene.activity.slice(-19), event];
    send(event);
  }

  peer.onDataChannel.subscribe((dataChannel) => {
    if (closed || dataChannel.label !== label || control) {
      dataChannel.close();
      return;
    }
    control = dataChannel;
    const start = () => {
      if (closed || heartbeat) return;
      clearTimeout(handshakeTimeout);
      selectCamera(initialCamera);
      void refreshTelemetry();
      heartbeat = setInterval(() => void refreshTelemetry(), 2000);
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
    if (closed || !answerSdp || transceiver.currentDirection !== "sendonly") {
      throw new Error("The WebRTC offer must accept outgoing camera video.");
    }
    handshakeTimeout = setTimeout(end, 15_000);
    return {
      answerSdp,
      iceServers: webrtcConfig.clientIceServers,
      dataChannelLabel: label,
      meta: { cameraId: initialCamera },
      onClose: close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
