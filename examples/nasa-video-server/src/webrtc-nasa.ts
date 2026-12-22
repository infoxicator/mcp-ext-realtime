import { randomUUID } from "node:crypto";
import type { RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, type RTCPeerConnection } from "werift";
import { getTelemetry, offlineVideo, resolveFeed, type NasaSource } from "./nasa-feeds.js";
import { createRtpForwarder, streamVideo } from "./nasa-video.js";
import {
  clientMessageSchema, DEFAULT_FEED, feedIdSchema, feedTitles,
  type FeedId, type SceneState,
} from "./protocol.js";

const subject: Record<FeedId, string> = {
  "iss-earth-orbit": "Earth",
  "nasa-artemis-moon": "Moon",
  "nasa-solar-dynamics": "Sun",
  "custom-live": "Custom feed",
};

export async function openNasa(connection: RealtimeServerConnection, peer: RTCPeerConnection) {
  const initialFeed = feedIdSchema.parse(connection.params.feedId ?? DEFAULT_FEED);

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

  const track = new MediaStreamTrack({ kind: "video" });
  peer.addTransceiver(track, { direction: "sendonly" });
  const forwardRtp = createRtpForwarder(track);
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let playback: { controller: AbortController; done: Promise<void>; feedId: FeedId } | undefined;
  const { signal: closed } = connection;

  const stop = async () => {
    clearInterval(heartbeat);
    playback?.controller.abort();
    track.stop();
    await playback?.done;
  };

  const end = () => void connection.end("source_ended");

  const broadcast = () => {
    const { iss } = scene;
    scene.objects = scene.source === "fallback" ? [] : [
      subject[scene.cameraId === "custom-live" && scene.source === "nasa-cdn-video" ? DEFAULT_FEED : scene.cameraId],
    ];
    if (iss) {
      scene.objects.push(`ISS Orbit ${Math.round(iss.altitudeKm)} km`, iss.visibility === "daylight" ? "Daylight" : "Eclipsed");
    }
    scene.timestamp = Date.now();
    connection.sendApp(scene);
  };

  const refreshTelemetry = async (force = false) => {
    const telemetry = await getTelemetry(force);
    if (closed.aborted) return;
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
    if (closed.aborted || (playback?.feedId === feedId && scene.source !== "fallback")) return;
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

  const receive = (payload: unknown) => {
    const result = clientMessageSchema.safeParse(payload);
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

  const start = () => {
    selectFeed(initialFeed);
    broadcast();
    void refreshTelemetry();
    heartbeat = setInterval(() => {
      broadcast();
      void refreshTelemetry();
    }, 2000);
  };

  // Populate the first scene before the client can issue an immediate bookmark.
  Object.assign(scene, await getTelemetry());
  return { start, receive, stop };
}
