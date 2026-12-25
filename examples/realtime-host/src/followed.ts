/**
 * The sources that the host follows in the background: several at once, from any server, each with a short history that the model can look back at.
 * This is apart from the one source that the user has open. It needs no App, and has no code for a particular server.
 */
import { connectSource, type ConnectSourceOptions, type RealtimeConnection } from "@mcp-realtime/ext-realtime/client";
import type { RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import { ClockEstimate } from "../../cross-server-watch/src/host/clock";
import { SourceHistory, type Item, type Status } from "../../cross-server-watch/src/host/history";
import { Timing } from "../../cross-server-watch/src/host/timing";
import { historyTools, namedSources, type HistoryTool } from "../../cross-server-watch/src/host/tools";
import { capture, SOUND_OFF_BY_MS, SOUND_RATE } from "./capture";
import type { ConnectedServer } from "./mcp-client";
import type { ConsentRequest } from "./sources";

export const KEEP_MS = 30_000;
const RETRY_MS = 1_000;
/** A longer jump than this is a real gap, and not the browser's unevenness. */
const SOUND_JUMP_MS = 120;

export type HostTool = HistoryTool<string>;

export interface Followed {
  name: string;
  server: ConnectedServer;
  source: RealtimeSource;
  history: SourceHistory<string>;
  status: Status | "connecting";
  stream: MediaStream | null;
}

interface Entry extends Followed { controller: AbortController; connection?: RealtimeConnection }

export interface FollowedSourcesOptions {
  servers: () => ConnectedServer[];
  consent: (request: ConsentRequest, signal: AbortSignal) => Promise<boolean>;
  onChange: (followed: Followed[]) => void;
  /** Why the model may not have anything from a server now, such as when the user paused it. */
  withheld?: (server: ConnectedServer) => string | undefined;
  /** For runtimes without WebRTC or WebSocket globals. */
  connect?: Pick<ConnectSourceOptions, "WebSocket" | "createPeer">;
}

export class FollowedSources {
  private readonly entries = new Map<string, Entry>();
  private readonly clocks = new Map<string, ClockEstimate>();

  constructor(private readonly options: FollowedSourcesOptions) {}

  private sources() {
    return namedSources(this.options.servers().filter(({ status }) => status === "online").map((server) => ({ name: server.name, sources: server.sources, server })));
  }
  /** The name of a source for `stop` and for the model. */
  nameOf(server: ConnectedServer, source: RealtimeSource) {
    return [...this.sources()].find(([, found]) => found.server.url === server.url && found.source.id === source.id)?.[0];
  }

  private changed() { this.options.onChange([...this.entries.values()].map(({ name, server, source, history, status, stream }) => ({ name, server, source, history, status, stream }))); }

  /** `confirm` is for the model. A user who chose the source agreed already. Returns what the model should know. */
  async follow(name: string, { confirm = true, signal }: { confirm?: boolean; signal?: AbortSignal } = {}): Promise<string> {
    const found = this.sources().get(name);
    if (!found) return `There is no source "${name}".`;
    if (this.entries.has(name)) return `"${name}" is already followed.`;
    const { server, source } = found;
    if (confirm && !await this.options.consent({ kind: "follow", server, source }, signal ?? new AbortController().signal)) return `The user refused "${name}".`;
    signal?.throwIfAborted();
    if (this.entries.has(name)) return `"${name}" is already followed.`;
    if (!this.clocks.has(server.url)) this.clocks.set(server.url, new ClockEstimate());
    const entry: Entry = {
      name, server, source, status: "connecting", stream: null, controller: new AbortController(),
      history: new SourceHistory<string>(name, server.name, source.title, source.description ?? "", this.clocks.get(server.url)!, KEEP_MS),
    };
    this.entries.set(name, entry);
    this.changed();
    try {
      await this.open(entry);
    } catch (error) {
      if (this.entries.get(name) === entry) await this.stop(name);
      throw error;
    }
    return `Following "${name}". Use look_back to see what it sent.`;
  }

  private set(entry: Entry, status: Status) {
    if (this.entries.get(entry.name) !== entry) return;
    entry.status = entry.history.status = status;
    this.changed();
  }

  private async open(entry: Entry): Promise<void> {
    const { server, source, history, controller: { signal } } = entry;
    const timing = new Timing(source);
    const { timed } = timing;
    let peer: RTCPeerConnection | undefined;
    const connection = await connectSource(server.client!, source, {
      ...this.options.connect, signal,
      createPeer: (config) => peer = this.options.connect?.createPeer?.(config) ?? new RTCPeerConnection(config),
    });
    if (signal.aborted) return void connection.close();
    entry.connection = connection;
    const add = (item: Item<string>) => { if (!signal.aborted) history.add(item); };

    timing.listen(connection, history.clock, ({ unit, intervalMs, values, start }) =>
      add({ kind: "samples", unit, intervalMs, values, from: start, to: start + values.length * intervalMs, arrived: Date.now(), timed: true }));

    let stopCapture: (() => void) | undefined;
    const showStream = () => {
      stopCapture?.();
      entry.stream = connection.mediaStream;
      this.changed();
      if (!entry.stream) return;
      let heardUntil = -Infinity;
      stopCapture = capture(entry.stream, () => peer?.getReceivers() ?? [], {
        picture: (jpeg, rtp) => {
          const arrived = Date.now();
          timing.whenKnown("video", () => {
            const at = rtp === undefined ? undefined : timing.capturedAt("video", rtp);
            add({ kind: "picture", jpeg, from: at ?? arrived, to: at ?? arrived, arrived, timed: at !== undefined });
          });
        },
        sound: (pcm, rtp) => {
          const arrived = Date.now();
          const lasts = pcm.length / SOUND_RATE * 1000;
          timing.whenKnown("audio", () => {
            const at = rtp === undefined ? undefined : timing.capturedAt("audio", rtp);
            // The blocks follow each other without a break, but the times the browser gives for them are uneven.
            const from = Math.abs((at ?? arrived) - lasts - heardUntil) < SOUND_JUMP_MS ? heardUntil : (at ?? arrived) - lasts;
            heardUntil = from + lasts;
            add({ kind: "sound", rate: SOUND_RATE, pcm, from, to: heardUntil, arrived, timed: at !== undefined, offByMs: SOUND_OFF_BY_MS });
          });
        },
      });
    };
    connection.onMediaStream(showStream);
    if (connection.mediaStream) showStream();

    // Without media or timed data, what the server says about its state is all there is to remember.
    if (!timed && !source.media?.some(({ direction }) => direction === "server-to-host")) {
      const keep = () => {
        const text = connection.observation?.content.map((block) => block.type === "text" ? block.text : `[${block.type}]`).join("\n");
        if (text) add({ kind: "state", text, from: Date.now(), to: Date.now(), arrived: Date.now(), timed: false });
      };
      connection.onObservation(keep);
      keep();
    }

    connection.onStateChange((state) => {
      if (state !== "closed") return;
      stopCapture?.();
      if (signal.aborted) return;
      entry.stream = null;
      this.set(entry, "connection lost");
      void this.reopen(entry);
    });
    this.set(entry, "live");
  }

  private async reopen(entry: Entry): Promise<void> {
    while (!entry.controller.signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      try { return await this.open(entry); } catch { /* Try again until the user stops it. */ }
    }
  }

  /** Ends one source and deletes what was kept of it. The others go on. */
  async stop(name: string): Promise<string> {
    const entry = this.entries.get(name);
    if (!entry) return `"${name}" is not followed.`;
    this.entries.delete(name);
    entry.history.forget("stopped by the user");
    entry.controller.abort(new DOMException("The source was stopped.", "AbortError"));
    this.changed();
    await entry.connection?.close();
    return `Stopped "${name}".`;
  }

  async close(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((name) => this.stop(name)));
  }

  /** What the model can call. There is nothing to offer without a source. */
  tools(): HostTool[] {
    if (!this.sources().size) return [];
    const tools = historyTools<string>({
      keepMs: KEEP_MS, history: (name) => this.entries.get(name)?.history,
      sources: () => [...this.sources()].map(([name, { server, source }]) => [name, { server: server.name, source }]),
      follow: (name, signal) => this.follow(name, { signal }), stop: (name) => this.stop(name),
    });
    const refusal = (name: unknown) => {
      const found = this.sources().get(String(name));
      return found && this.options.withheld?.(found.server);
    };
    return tools.map((tool) => tool.name !== "look_back" && tool.name !== "follow_source" ? tool : {
      ...tool,
      call: async (args, signal) => {
        const refused = () => { const why = refusal(args.source); return why === undefined ? undefined : { text: why, images: [], isError: true }; };
        // The user can pause while it runs.
        return refused() ?? await tool.call(args, signal).then((result) => refused() ?? result);
      },
    });
  }
}
