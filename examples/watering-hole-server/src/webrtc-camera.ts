import { randomUUID } from "node:crypto";
import type { RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, type RTCPeerConnection } from "werift";
import { archiveNetworkUnavailable, resolveFeed, type VideoSource } from "./feeds.js";
import {
  cameraIdSchema, cameras, clientMessageSchema, commands, DEFAULT_CAMERA, logEvent,
  type CameraId, type SceneState, type serverMessageSchema,
} from "./protocol.js";
import { getTelemetry } from "./telemetry.js";
import { createRtpForwarder, streamVideo } from "./video.js";
import type { z } from "zod";

export function openCamera(connection: RealtimeServerConnection, peer: RTCPeerConnection) {
  const initialCamera = cameraIdSchema.parse(connection.params.cameraId ?? DEFAULT_CAMERA);
  const scene: SceneState = {
    type: "scene:state", cameraId: initialCamera, cameraName: cameras[initialCamera].name,
    location: cameras[initialCamera].location, source: "loading", videoTitle: null, credit: null,
    telemetry: null, activity: [], timestamp: Date.now(),
  };

  const track = new MediaStreamTrack({ kind: "video" });
  peer.addTransceiver(track, { direction: "sendonly" });
  const forwardRtp = createRtpForwarder(track);
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let playback: { controller: AbortController; done: Promise<void> } | undefined;
  const { signal: closed } = connection;

  async function stop() {
    clearInterval(heartbeat);
    playback?.controller.abort();
    track.stop();
    await playback?.done;
  }

  const send = (message: z.infer<typeof serverMessageSchema>) => connection.sendApp(message);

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
      if (closed.aborted) return;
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
    if (closed.aborted) return;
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

  function receive(payload: unknown) {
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

  function start() {
    selectCamera(initialCamera);
    void refreshTelemetry();
    heartbeat = setInterval(() => void refreshTelemetry(), 2000);
  }

  return { start, receive, stop };
}
