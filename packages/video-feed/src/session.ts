import type { FeedDefinition } from "./server.js";
import type { FeedState, Note } from "./protocol.js";
import type { VideoSource } from "./sources.js";
import type { VideoOutput } from "./video.js";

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

/** Who watches, and how their view gets the state. A realtime connection is one. */
export interface Viewer {
  readonly caller: string;
  readonly params: unknown;
  sendApp(payload: unknown): void;
}

/** One viewer: which camera they watch, and the video for it. */
export class FeedSession {
  private readonly state: FeedState;
  private playback?: { controller: AbortController; done: Promise<void> };
  private lastChange?: string;

  constructor(
    readonly viewer: Viewer,
    private readonly output: VideoOutput,
    private readonly feed: FeedDefinition,
    private readonly conditions: () => unknown,
    private readonly notes: () => Note[],
    private readonly onChange: () => void,
    private readonly addNote: (note: Pick<Note, "kind" | "text" | "cameraId" | "by">) => Promise<unknown>,
  ) {
    const { cameraId } = feed.paramsSchema.parse(viewer.params);
    this.state = {
      type: "feed:state", cameraId, cameraName: feed.cameras[cameraId].name, location: feed.cameras[cameraId].location,
      footage: "loading", videoTitle: null, credit: null, conditions: null, notes: [],
    };
  }

  start() {
    this.select(this.state.cameraId);
  }

  async stop() {
    this.playback?.controller.abort();
    this.output.stop?.();
    await this.playback?.done;
  }

  /** Shows the state to the user. */
  publish() {
    this.state.conditions = this.conditions();
    this.state.notes = this.notes();
    this.viewer.sendApp(this.state);
    this.onChange();
  }

  get live() { return this.state.footage === "live"; }

  /** What this viewer watches, for the model. */
  describe() {
    const { cameraName, location } = this.state;
    return `${cameraName} (${location}). ${describeFootage(this.state)}${this.lastChange ? `\nLast change: ${this.lastChange}` : ""}`;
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
      try {
        await this.output.play(source, signal, () => this.show(source === "test-pattern" ? { footage: source } : source));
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
