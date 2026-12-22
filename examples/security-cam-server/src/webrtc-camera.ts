import type { RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, type RTCPeerConnection } from "werift";
import {
  cameraCommandSchema, cameraIdSchema, cameras,
  DEFAULT_CAMERA, ptzLabels, sceneEvents,
  type SceneEvent, type SceneState,
} from "./camera.js";
import { startCameraVideo, type CameraSource } from "./camera-video.js";

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export function openCamera(connection: RealtimeServerConnection, peer: RTCPeerConnection, source: CameraSource) {
  const cameraId = cameraIdSchema.parse(connection.params.cameraId ?? DEFAULT_CAMERA);
  const camera = cameras[cameraId];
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

  const track = new MediaStreamTrack({ kind: "video" });
  peer.addTransceiver(track, { direction: "sendonly" });
  let event: SceneEvent = "clear";
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let video: ReturnType<typeof startCameraVideo> | undefined;

  const stop = async () => {
    clearInterval(heartbeat);
    track.stop();
    await video?.then((stopVideo) => stopVideo(), () => undefined);
  };

  const fail = (error: Error) => {
    if (connection.signal.aborted) return;
    console.error(`[security-cam-server] ${cameraId}: ${error.message}`);
    void connection.end("source_ended");
  };

  const broadcast = () => {
    scene.timestamp = Date.now();
    connection.sendApp(scene);
  };

  const receive = (payload: unknown) => {
    const result = cameraCommandSchema.safeParse(payload);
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

  const start = () => {
    video = startCameraVideo(source, track, scene, () => event, connection.signal, fail);
    void video.catch(fail);
    broadcast();
    heartbeat = setInterval(broadcast, 1000);
  };

  return { start, receive, stop };
}
