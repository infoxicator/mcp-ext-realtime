import {
  connectSource, getRealtimeReference, listSources, type ConnectSourceOptions, type RealtimeConnection,
} from "@mcp-realtime/ext-realtime/client";
import type { EndReason, RealtimeProfile, RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { ConnectedServer } from "./mcp-client";

/** What the user is asked. The microphone is always asked about on its own. */
export interface ConsentRequest {
  kind: "connect" | "microphone";
  server: ConnectedServer;
  source: RealtimeSource;
}

export interface OpenedSource {
  server: ConnectedServer;
  source: RealtimeSource;
  params?: Record<string, unknown>;
  profile?: RealtimeProfile;
}

export type SourceState =
  | { status: "idle" }
  | OpenedSource & { status: "connecting" }
  | OpenedSource & { status: "open"; connection: RealtimeConnection; sendingMicrophone: boolean }
  | OpenedSource & { status: "ended"; reason: string };

interface OpenOptions {
  params?: Record<string, unknown>;
  profile?: RealtimeProfile;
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

const END_REASONS: Record<EndReason, string> = {
  token_expiry: "Access expired",
  insufficient_authorization: "You no longer have access",
  revoked: "Access was revoked",
  source_ended: "The source ended",
};

export const acceptsMicrophone = (source: RealtimeSource) =>
  Boolean(source.media?.some(({ kind, direction }) => kind === "audio" && direction === "host-to-server"));

/** The realtime connection the host owns. There is one at a time, and opening another replaces it. */
export class SourceController {
  private current: SourceState = { status: "idle" };
  private attempt?: AbortController;
  private microphone?: MediaStreamTrack;

  constructor(private readonly options: SourceControllerOptions) {}

  get state(): SourceState {
    return this.current;
  }

  /** Opens the source that a tool result refers to, if the user agrees. Returns what the model should know. */
  async follow(server: ConnectedServer, result: CallToolResult, signal?: AbortSignal): Promise<string | undefined> {
    const reference = result.isError ? undefined : getRealtimeReference(result);
    if (!reference) return undefined;
    const { current } = this;
    if (current.status === "open" && current.server.url === server.url && current.source.id === reference.sourceId &&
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
  async open(server: ConnectedServer, sourceId: string, options: OpenOptions = {}): Promise<RealtimeConnection | undefined> {
    const { client } = server;
    if (!client) throw new Error(`${server.name} is not connected.`);
    this.attempt?.abort(new DOMException("Another source was chosen.", "AbortError"));
    const attempt = this.attempt = new AbortController();
    const signal = options.signal ? AbortSignal.any([attempt.signal, options.signal]) : attempt.signal;
    let microphone: MediaStreamTrack | undefined;
    let connection: RealtimeConnection | undefined;
    try {
      // A tool can refer to a source that is new, and ICE credentials expire, so ask again each time.
      const source = server.supportsRealtime ? (await listSources(client)).find(({ id }) => id === sourceId) : undefined;
      signal.throwIfAborted();
      if (!source) throw new Error(`${server.name} does not offer the source "${sourceId}".`);
      if (options.confirm && !await this.options.consent({ kind: "connect", server, source }, signal)) return undefined;
      signal.throwIfAborted();
      if (acceptsMicrophone(source) && await this.options.consent({ kind: "microphone", server, source }, signal)) {
        microphone = await this.options.getMicrophone().catch((error: unknown) => {
          this.options.onNotice?.(`The microphone is not shared: ${error instanceof Error ? error.message : String(error)}`);
          return undefined;
        });
      }
      signal.throwIfAborted();

      const opened: OpenedSource = { server, source, params: options.params, profile: options.profile };
      const closed = this.release();
      this.change({ status: "connecting", ...opened });
      await closed;
      connection = await connectSource(client, source, {
        ...this.options.connect, params: options.params, profile: options.profile, signal, tracks: microphone ? [microphone] : [],
      });
      signal.throwIfAborted();
      this.hold(opened, connection, microphone);
      return connection;
    } catch (error) {
      microphone?.stop();
      void connection?.close();
      if (this.attempt === attempt && this.current.status === "connecting") this.change({ status: "idle" });
      throw error;
    } finally {
      if (this.attempt === attempt) this.attempt = undefined;
    }
  }

  private hold(opened: OpenedSource, connection: RealtimeConnection, microphone?: MediaStreamTrack) {
    this.microphone = microphone;
    // The device can go away. `stop()` does not fire this.
    microphone?.addEventListener("ended", () => { if (this.microphone === microphone) this.stopMicrophone(); });
    connection.onStateChange((state) => {
      if (state !== "closed" || this.current.status !== "open" || this.current.connection !== connection) return;
      this.dropMicrophone();
      this.change({ status: "ended", ...opened, reason: connection.ended ? END_REASONS[connection.ended] : "The connection was lost" });
    });
    this.change({ status: "open", ...opened, connection, sendingMicrophone: Boolean(microphone) });
  }

  /** Opens the last source again. Asks about the microphone again too. */
  async reopen(): Promise<RealtimeConnection | undefined> {
    if (this.current.status !== "open" && this.current.status !== "ended") return undefined;
    const { server, source, params, profile } = this.current;
    return this.open(server, source.id, { params, profile });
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

  private release(): Promise<void> | undefined {
    const { current } = this;
    this.current = { status: "idle" };
    this.dropMicrophone();
    return current.status === "open" ? current.connection.close() : undefined;
  }

  private change(state: SourceState) {
    this.current = state;
    this.options.onChange(state);
  }
}
