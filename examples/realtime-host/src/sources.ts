import {
  connectSource, followState, getRealtimeReference, listSources, type ConnectSourceOptions, type LiveState, type RealtimeConnection,
} from "@mcp-realtime/ext-realtime/client";
import type { EndReason, RealtimeProfile, RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import { offeredWays, otherWay, type StateWay } from "@mcp-realtime/state-compare";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { ConnectedServer } from "./mcp-client";

/** What the user is asked. The microphone is always asked about on its own. To follow is to remember in the background. */
export interface ConsentRequest {
  kind: "connect" | "microphone" | "follow";
  server: ConnectedServer;
  source: RealtimeSource;
  /** What a tool asked for, such as which app to hear. The source's title does not say it. */
  params?: Record<string, unknown>;
}

export interface OpenedSource {
  server: ConnectedServer;
  source: RealtimeSource;
  params?: Record<string, unknown>;
  profile?: RealtimeProfile;
  /** Follow the state resource without a realtime connection. */
  stateOnly?: boolean;
}

/** Where the model's live state comes from. */
export interface ModelState {
  way: StateWay;
  state: LiveState;
}

export type SourceState =
  | { status: "idle" }
  | OpenedSource & { status: "connecting" }
  | OpenedSource & {
    status: "open";
    /** Missing for `stateOnly`. */
    connection?: RealtimeConnection;
    /** Missing when the source has no live state for a model. */
    model?: ModelState;
    sendingMicrophone: boolean;
  }
  | OpenedSource & { status: "ended"; reason: string };

interface OpenOptions {
  params?: Record<string, unknown>;
  profile?: RealtimeProfile;
  stateOnly?: boolean;
  signal?: AbortSignal;
  /** Ask first. Not needed when the user chose the source. */
  confirm?: boolean;
}

export interface SourceControllerOptions {
  /** Rejects when `signal` aborts. */
  consent: (request: ConsentRequest, signal: AbortSignal) => Promise<boolean>;
  getMicrophone: () => Promise<MediaStreamTrack>;
  onChange: (state: SourceState) => void;
  onNotice?: (message: string) => void;
  /** For runtimes without WebRTC or WebSocket globals. */
  connect?: Pick<ConnectSourceOptions, "WebSocket" | "createPeer" | "iceTransportPolicy">;
}

export const STATE_WAY_LABELS: Record<StateWay, string> = { resource: "subscribed resource", observations: "observations" };

/** So that a server that never answers does not hold up the connection. */
const FOLLOW_TIMEOUT_MS = 5_000;

const END_REASONS: Record<EndReason, string> = {
  token_expiry: "Access expired",
  insufficient_authorization: "You no longer have access",
  revoked: "Access was revoked",
  source_ended: "The source ended",
};

/** Only WebRTC carries sound to the server. A WebSocket has messages only. */
export const acceptsMicrophone = (source: RealtimeSource, profile = source.profiles[0]) =>
  profile === "webrtc" && Boolean(source.media?.some(({ kind, direction }) => kind === "audio" && direction === "host-to-server"));

/** The realtime connection the host owns. There is one at a time, and opening another replaces it. */
export class SourceController {
  private current: SourceState = { status: "idle" };
  private attempt?: AbortController;
  private microphone?: MediaStreamTrack;
  private stateWay: StateWay = "resource";

  constructor(private readonly options: SourceControllerOptions) {}

  get state(): SourceState {
    return this.current;
  }

  /** Opens the source that a tool result refers to, if the user agrees. Returns what the model should know. */
  async follow(server: ConnectedServer, result: CallToolResult, signal?: AbortSignal): Promise<string | undefined> {
    const reference = result.isError ? undefined : getRealtimeReference(result);
    if (!reference) return undefined;
    const { current } = this;
    if (current.status === "open" && current.connection && current.server.url === server.url && current.source.id === reference.sourceId &&
        JSON.stringify(current.params ?? {}) === JSON.stringify(reference.params ?? {})) {
      return "The live source is already connected.";
    }
    try {
      const connection = await this.open(server, reference.sourceId, { params: reference.params, signal, confirm: true });
      return connection
        ? "The user agreed, and the host connected the live source. Its current state follows."
        : "The user declined to connect the live source. Continue without it.";
    } catch (error) {
      signal?.throwIfAborted();
      const message = error instanceof Error ? error.message : String(error);
      this.options.onNotice?.(message);
      return `The host could not connect the live source: ${message}`;
    }
  }

  /** Resolves to undefined if the user declined. */
  async open(server: ConnectedServer, sourceId: string, options: OpenOptions = {}): Promise<SourceState | undefined> {
    const { client } = server;
    if (!client) throw new Error(`${server.name} is not connected.`);
    this.attempt?.abort(new DOMException("Another source was chosen.", "AbortError"));
    const attempt = this.attempt = new AbortController();
    const signal = options.signal ? AbortSignal.any([attempt.signal, options.signal]) : attempt.signal;
    let microphone: MediaStreamTrack | undefined;
    let connection: RealtimeConnection | undefined;
    let model: ModelState | undefined;
    const { stateOnly } = options;
    try {
      // A tool can refer to a source that is new, and ICE credentials expire, so ask again each time.
      const source = server.supportsRealtime ? (await listSources(client)).find(({ id }) => id === sourceId) : undefined;
      signal.throwIfAborted();
      if (!source) throw new Error(`${server.name} does not offer the source "${sourceId}".`);
      if (options.confirm && !await this.options.consent({ kind: "connect", server, source, params: options.params }, signal)) return undefined;
      signal.throwIfAborted();
      if (!stateOnly && acceptsMicrophone(source, options.profile) && await this.options.consent({ kind: "microphone", server, source }, signal)) {
        microphone = await this.options.getMicrophone().catch((error: unknown) => {
          this.options.onNotice?.(`The microphone is not shared: ${error instanceof Error ? error.message : String(error)}`);
          return undefined;
        });
      }
      signal.throwIfAborted();

      const opened: OpenedSource = { server, source, params: options.params, profile: options.profile, stateOnly };
      const closed = this.release();
      this.change({ status: "connecting", ...opened });
      await closed;
      if (!stateOnly) {
        connection = await connectSource(client, source, {
          ...this.options.connect, params: options.params, profile: options.profile, signal, tracks: microphone ? [microphone] : [],
        });
      }
      model = await this.pickState(opened, connection, signal);
      signal.throwIfAborted();
      if (stateOnly && !model) throw new Error(`${source.title} has no state that can be followed without a connection.`);
      this.hold(opened, connection, model, microphone);
      return this.current;
    } catch (error) {
      microphone?.stop();
      void connection?.close();
      if (model?.way === "resource") void model.state.close();
      if (this.attempt === attempt && this.current.status === "connecting") this.change({ status: "idle" });
      throw error;
    } finally {
      if (this.attempt === attempt) this.attempt = undefined;
    }
  }

  /** The chosen way, or the other one if the source does not offer it or it fails. */
  private async pickState({ server, source }: OpenedSource, connection: RealtimeConnection | undefined, signal?: AbortSignal): Promise<ModelState | undefined> {
    const offered = offeredWays(source).filter((way) => way === "resource" || connection);
    for (const way of [this.stateWay, otherWay(this.stateWay)].filter((way) => offered.includes(way))) {
      if (way === "observations") return { way, state: connection! };
      // `followState` stops when its signal aborts, so it must not get one that outlives the start.
      const start = new AbortController();
      const abort = () => start.abort(signal?.reason);
      signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(() => start.abort(new Error("The server did not answer in time.")), FOLLOW_TIMEOUT_MS);
      try {
        return { way, state: await followState(server.client!, source, { signal: start.signal }) };
      } catch (error) {
        signal?.throwIfAborted();
        const reason = server.client!.getProtocolEra() === "legacy" ? "the server uses an older version of MCP"
          : error instanceof Error ? error.message : String(error);
        this.options.onNotice?.(`Could not subscribe to the state of ${source.title}: ${reason}.${offered.includes("observations") ? " The model gets observations instead." : ""}`);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      }
    }
    return undefined;
  }

  /** How the model gets live state. Applies to the open source at once. */
  async setStateWay(way: StateWay): Promise<void> {
    this.stateWay = way;
    const before = this.current;
    if (before.status !== "open" || before.model?.way === way || !offeredWays(before.source).includes(way)) return;
    const next = await this.pickState(before, before.connection);
    const { current } = this;
    if (current.status !== "open" || current.model !== before.model || this.stateWay !== way) {
      if (next?.way === "resource") await next.state.close();
      return;
    }
    if (next) this.watchState(next);
    this.change({ ...current, model: next });
    if (before.model?.way === "resource") await before.model.state.close();
  }

  private watchState(model: ModelState) {
    if (model.way !== "resource") return;
    model.state.onStateChange(() => {
      const { current } = this;
      if (current.status !== "open" || current.model !== model) return;
      if (!current.connection) {
        const { status: _, model: _model, sendingMicrophone: _microphone, ...opened } = current;
        return this.change({ ...opened, status: "ended", reason: "The server no longer lets you follow this source" });
      }
      const fallback = offeredWays(current.source).includes("observations");
      this.options.onNotice?.(`The subscription to ${current.source.title} ended.${fallback ? " The model gets observations instead." : ""}`);
      this.change({ ...current, model: fallback ? { way: "observations", state: current.connection } : undefined });
    });
  }

  private hold(opened: OpenedSource, connection?: RealtimeConnection, model?: ModelState, microphone?: MediaStreamTrack) {
    this.microphone = microphone;
    // The device can go away. `stop()` does not fire this.
    microphone?.addEventListener("ended", () => { if (this.microphone === microphone) this.stopMicrophone(); });
    if (model) this.watchState(model);
    connection?.onStateChange((state) => {
      if (state !== "closed" || this.current.status !== "open" || this.current.connection !== connection) return;
      this.dropMicrophone();
      this.dropState(this.current);
      this.change({ status: "ended", ...opened, reason: connection.ended ? END_REASONS[connection.ended] : "The connection was lost" });
    });
    this.change({ status: "open", ...opened, connection, model, sendingMicrophone: Boolean(microphone) });
  }

  /** Opens the last source again. Asks about the microphone again too. */
  async reopen(): Promise<SourceState | undefined> {
    if (this.current.status !== "open" && this.current.status !== "ended") return undefined;
    const { server, source, params, profile, stateOnly } = this.current;
    return this.open(server, source.id, { params, profile, stateOnly });
  }

  stopMicrophone(): void {
    this.dropMicrophone();
    if (this.current.status === "open") this.change({ ...this.current, sendingMicrophone: false });
  }

  /** The user stopped or left. Also cancels an open that is in progress. */
  async close(): Promise<void> {
    this.attempt?.abort(new DOMException("The source was closed.", "AbortError"));
    this.attempt = undefined;
    const idle = this.current.status === "idle";
    const closed = this.release();
    if (!idle) this.change({ status: "idle" });
    await closed;
  }

  private dropMicrophone() {
    this.microphone?.stop();
    this.microphone = undefined;
  }

  private dropState(current: SourceState) {
    if (current.status === "open" && current.model?.way === "resource") void current.model.state.close();
  }

  private release(): Promise<void> | undefined {
    const { current } = this;
    this.current = { status: "idle" };
    this.dropMicrophone();
    this.dropState(current);
    return current.status === "open" ? current.connection?.close() : undefined;
  }

  private change(state: SourceState): void {
    this.current = state;
    this.options.onChange(state);
  }
}
