import type { RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, type RTCPeerConnection } from "werift";
import type { FeedDefinition } from "./server.js";
import type { FeedState, Note } from "./protocol.js";
import type { VideoSource } from "./sources.js";
import { createRtpForwarder, streamVideo } from "./video.js";

const CONDITIONS_INTERVAL_MS = 2_000;

/** What the model must know about footage before it reads anything into the picture. */
export function describeFootage({ footage, videoTitle }: Pick<FeedState, "footage" | "videoTitle">): string {
  switch (footage) {
    case "live": return `The video is live: “${videoTitle}”.`;
    case "recording":
    case "archive": return `The video is recorded, not live: “${videoTitle}”, on a loop.`;
    case "test-pattern": return "No footage could be opened. The video is a test pattern.";
    case "unavailable": return "There is no video.";
    case "loading": return "The video is starting.";
  }
}

/** One viewer: which camera they watch, and the video for it. */
export class FeedSession {
  private readonly state: FeedState;
  private readonly forwardRtp: ReturnType<typeof createRtpForwarder>;
  private readonly track = new MediaStreamTrack({ kind: "video" });
  private playback?: { controller: AbortController; done: Promise<void> };
  private refresh?: ReturnType<typeof setInterval>;
  private lastChange?: string;

  constructor(
    readonly connection: RealtimeServerConnection,
    peer: RTCPeerConnection,
    private readonly feed: FeedDefinition,
    private readonly notes: () => Note[],
    private readonly addNote: (note: Pick<Note, "kind" | "text" | "cameraId" | "by">) => Promise<unknown>,
  ) {
    const { cameraId } = feed.paramsSchema.parse(connection.params);
    this.state = {
      type: "feed:state", cameraId, cameraName: feed.cameras[cameraId].name, location: feed.cameras[cameraId].location,
      footage: "loading", videoTitle: null, credit: null, conditions: null, notes: [],
    };
    peer.addTransceiver(this.track, { direction: "sendonly" });
    this.forwardRtp = createRtpForwarder(this.track);
  }

  start() {
    this.select(this.state.cameraId);
    const refresh = async () => {
      const conditions = await this.feed.conditions().catch(() => null);
      if (!conditions || JSON.stringify(conditions) === JSON.stringify(this.state.conditions)) return;
      this.state.conditions = conditions;
      this.publish();
    };
    void refresh();
    this.refresh = setInterval(() => void refresh(), CONDITIONS_INTERVAL_MS);
  }

  async stop() {
    clearInterval(this.refresh);
    this.playback?.controller.abort();
    this.track.stop();
    await this.playback?.done;
  }

  publish() {
    this.state.notes = this.notes();
    this.connection.sendApp(this.state);
    const { cameraName, location, footage, conditions, notes } = this.state;
    const said = notes.slice(-3).map(({ by, kind, cameraId, text }) =>
      `${kind} on ${this.feed.cameras[cameraId].name} by the ${by === "human" ? "user" : "model"}: “${text}”`);
    this.connection.publishObservation([{ type: "text", text: [
      `${cameraName} (${location}). ${describeFootage(this.state)}`,
      ...(conditions ? [
        `${footage === "live" ? "Current" : "Current, so it may not match the picture"}: ${this.feed.describeConditions(conditions, "brief")}`,
      ] : []),
      ...(this.lastChange ? [`Last change: ${this.lastChange}`] : []),
      ...(said.length ? [`Notes: ${said.join("; ")}.`] : []),
    ].join("\n") }]);
  }

  receive(payload: unknown) {
    const { data: command } = this.feed.protocol.clientMessageSchema.safeParse(payload);
    if (command?.type === "feed:note") {
      void this.addNote({ by: "human", kind: command.kind, text: command.text, cameraId: this.state.cameraId });
    } else if (command) {
      const { cameraId, cameraName, footage } = this.state;
      if (command.cameraId === cameraId && footage !== "test-pattern" && footage !== "unavailable") return;
      const problem = this.feed.cameras[command.cameraId].unavailable?.();
      if (problem) return;
      if (command.cameraId !== cameraId) this.lastChange = `the user switched here from ${cameraName}.`;
      this.select(command.cameraId);
    }
  }

  private show(source: Partial<Pick<VideoSource, "title" | "location" | "credit">> & Pick<FeedState, "footage">) {
    const camera = this.feed.cameras[this.state.cameraId];
    Object.assign(this.state, {
      cameraName: camera.name, location: source.location ?? camera.location, footage: source.footage,
      videoTitle: source.title ?? null, credit: source.credit ?? null,
    });
    this.publish();
  }

  private select(cameraId: string) {
    const previous = this.playback;
    previous?.controller.abort();
    const controller = new AbortController();
    this.state.cameraId = cameraId;
    this.show({ footage: "loading" });
    // Wait for the previous FFmpeg to exit before sending from another source.
    const done = (async () => {
      await previous?.done;
      if (!controller.signal.aborted) await this.play(cameraId, controller.signal);
    })().catch((error) => {
      console.error(`[${this.feed.name}] Video:`, error);
      if (!controller.signal.aborted) this.show({ footage: "unavailable" });
    });
    this.playback = { controller, done };
  }

  /** Tries the camera's sources in order, and ends with a test pattern. */
  private async play(cameraId: string, signal: AbortSignal) {
    const attempt = async (source: VideoSource | "test-pattern") => {
      const writePacket = this.forwardRtp();
      let started = false;
      try {
        await streamVideo(source, signal, (packet) => {
          if (!started) {
            started = true;
            this.show(source === "test-pattern" ? { footage: source } : source);
          }
          writePacket(packet);
        });
      } catch (error) {
        console.error(`[${this.feed.name}] ${cameraId} (${source === "test-pattern" ? source : source.footage}):`, (error as Error).message);
      }
    };
    for await (const source of this.feed.resolve(cameraId)) {
      if (signal.aborted) return;
      await attempt(source);
    }
    if (!signal.aborted) await attempt("test-pattern");
    if (!signal.aborted) this.show({ footage: "unavailable" });
  }
}
