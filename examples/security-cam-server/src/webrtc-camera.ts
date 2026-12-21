import {
  resolveServerWebRtcConfig,
  sanitizeSdpForRemoteTurn,
  waitForWeriftIceGathering,
  type WebRTCOpenContext,
  type WebRTCOpenResponse,
} from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, RTCPeerConnection, useVP8, type RTCDataChannel } from "werift";
import {
  cameraCommandSchema, cameraIdSchema, cameras, CONTROL_LABEL,
  DEFAULT_CAMERA, describeCamera, ptzLabels, sceneEvents,
  type SceneEvent, type SceneState,
} from "./camera.js";
import { startCameraVideo, type CameraSource } from "./camera-video.js";

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export async function openCamera(
  context: WebRTCOpenContext,
  source: CameraSource,
  closeSession: () => Promise<void>,
): Promise<WebRTCOpenResponse> {
  const cameraId = cameraIdSchema.parse(context.params.cameraId ?? DEFAULT_CAMERA);
  const camera = cameras[cameraId];
  const label = context.dataChannelLabel ?? CONTROL_LABEL;
  const meta = describeCamera(cameraId, source.kind);
  const scene: SceneState = {
    type: "scene:state",
    cameraId,
    cameraName: camera.name,
    source: source.kind,
    ptz: { pan: 0, tilt: 0, zoom: 1 },
    spotlight: false,
    anomaly: null,
    objects: source.kind === "sim" ? [...camera.objects] : [],
    timestamp: Date.now(),
    lastActions: {},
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
  const abort = new AbortController();
  let event: SceneEvent = "clear";
  let control: RTCDataChannel | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let handshakeTimeout: ReturnType<typeof setTimeout> | undefined;
  let video: ReturnType<typeof startCameraVideo> | undefined;
  let closing: Promise<void> | undefined;

  const close = () => {
    if (!closing) {
      abort.abort();
      clearInterval(heartbeat);
      clearTimeout(handshakeTimeout);
      track.stop();
      closing = Promise.allSettled([
        peer.close(),
        video?.then((stop) => stop(), () => undefined),
      ]).then((results) => {
        for (const result of results) {
          if (result.status === "rejected") console.error("[security-cam-server] Camera cleanup failed:", result.reason);
        }
      });
    }
    return closing;
  };

  const end = () => {
    if (abort.signal.aborted) return;
    void close();
    void closeSession().catch((error) => console.error("[security-cam-server] Source cleanup failed:", error));
  };

  const fail = (error: Error) => {
    if (abort.signal.aborted) return;
    console.error(`[security-cam-server] ${cameraId}: ${error.message}`);
    end();
  };

  const broadcast = () => {
    if (control?.readyState === "open" && !abort.signal.aborted) {
      scene.timestamp = Date.now();
      control.send(JSON.stringify(scene));
    }
  };

  const handleMessage = (raw: string | Buffer) => {
    if (abort.signal.aborted || raw.length > 4096) return;
    let body: unknown;
    try {
      body = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const result = cameraCommandSchema.safeParse(body);
    if (!result.success) return;
    const command = result.data;

    let action: string;
    switch (command.type) {
      case "ptz:move": {
        const { ptz } = scene;
        switch (command.direction) {
          case "left": ptz.pan = clamp(ptz.pan - 15, -100, 100); break;
          case "right": ptz.pan = clamp(ptz.pan + 15, -100, 100); break;
          case "up": ptz.tilt = clamp(ptz.tilt - 15, -100, 100); break;
          case "down": ptz.tilt = clamp(ptz.tilt + 15, -100, 100); break;
          case "zoom_in": ptz.zoom = Math.min(3, ptz.zoom + 0.25); break;
          case "zoom_out": ptz.zoom = Math.max(1, ptz.zoom - 0.25); break;
          case "reset": scene.ptz = { pan: 0, tilt: 0, zoom: 1 }; break;
        }
        action = ptzLabels[command.direction];
        break;
      }
      case "camera:spotlight":
        scene.spotlight = command.enabled;
        action = command.enabled ? "Spotlight on" : "Spotlight off";
        break;
      case "camera:flag":
        action = `Flagged: ${command.reason}`;
        break;
      case "scene:inject_event":
        event = command.event;
        scene.anomaly = event === "clear" ? null : sceneEvents[event];
        scene.objects = source.kind === "sim" ? [...camera.objects] : [];
        if (scene.anomaly) scene.objects.push(scene.anomaly);
        action = event === "clear" ? "Cleared scene" : sceneEvents[event];
        break;
    }
    scene.lastActions[command.actor] = { label: action, timestamp: Date.now() };
    broadcast();
  };

  peer.onDataChannel.subscribe((dataChannel) => {
    if (abort.signal.aborted || dataChannel.label !== label || control) {
      dataChannel.close();
      return;
    }
    control = dataChannel;
    const start = () => {
      if (abort.signal.aborted || video) return;
      clearTimeout(handshakeTimeout);
      video = startCameraVideo(source, track, scene, () => event, abort.signal, fail);
      void video.catch(fail);
      broadcast();
      heartbeat = setInterval(broadcast, 1000);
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
    if (abort.signal.aborted || !answerSdp || transceiver.currentDirection !== "sendonly") {
      throw new Error("The WebRTC offer must accept outgoing camera video.");
    }
    handshakeTimeout = setTimeout(end, 15_000);
    return {
      answerSdp,
      iceServers: webrtcConfig.clientIceServers,
      dataChannelLabel: label,
      meta,
      onClose: close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
