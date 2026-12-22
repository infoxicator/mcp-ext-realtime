import {
  AppMessageSchema, ObservationContentSchema, type EndReason, type ObservationContent, type RealtimeProfile, type ServerMessage,
} from "./protocol.js";
import type { ConnectionRecord } from "./store.js";

export const OBSERVATION_INTERVAL_MS = 500;
export const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** One open connection, the same for both profiles. */
export interface RealtimeServerConnection {
  readonly connectionId: string;
  readonly sourceId: string;
  readonly profile: RealtimeProfile;
  readonly caller: string;
  readonly params: Record<string, unknown>;
  readonly authorizedUntil?: Date;
  /** Aborts when the connection closes for any reason. */
  readonly signal: AbortSignal;
  /** Bytes waiting to be sent. Drop or pause frequent data when this grows. */
  readonly bufferedAmount: number;
  /**
   * Publish the complete current state for the model. Call it on every relevant change: the first is
   * sent at once, then at most two a second with only the latest, and an unchanged one is not sent.
   * It goes to this connection alone, so include only what `caller` may see.
   */
  publishObservation(content: ObservationContent[]): void;
  /** Send application data to the user's view. Dropped if the connection is not open. */
  sendApp(payload: unknown): void;
  sendBinary(bytes: Uint8Array): void;
  /** Tell the host why, then close. */
  end(reason: EndReason): Promise<void>;
}

export interface ConnectionHandlers {
  /** The connection is open. Publish the first observation here. */
  onConnect?: (connection: RealtimeServerConnection) => void | Promise<void>;
  /** Input from the user's side. Take who acted from `connection.caller`, never from an `actor` field. */
  onApp?: (connection: RealtimeServerConnection, payload: unknown) => void | Promise<void>;
  onBinary?: (connection: RealtimeServerConnection, bytes: Uint8Array) => void | Promise<void>;
  /** Runs once after `onPeer` or `onConnect`, however the connection closed. */
  onClose?: (connection: RealtimeServerConnection) => void | Promise<void>;
}

/** A WebSocket or a WebRTC peer. */
export interface Link {
  readonly bufferedAmount: number;
  send(data: string | Uint8Array): void;
  /** Stop media at once, deliver what was sent, then close. */
  close(): void | Promise<void>;
}

export class ServerConnection implements RealtimeServerConnection {
  readonly connectionId: string;
  readonly sourceId: string;
  readonly profile: RealtimeProfile;
  readonly caller: string;
  readonly params: Record<string, unknown>;
  readonly authorizedUntil?: Date;
  private readonly abort = new AbortController();
  private open = false;
  private closing?: Promise<void>;
  private deadline?: ReturnType<typeof setTimeout>;
  private pending?: () => ObservationContent[];
  private lastObservation?: string;
  private lastObservationAt = -Infinity;
  private observationTimer?: ReturnType<typeof setTimeout>;
  private seq = 0;

  constructor(
    record: ConnectionRecord,
    private readonly handlers: ConnectionHandlers,
    private readonly link: Link,
    private readonly onClosed: () => void | Promise<void>,
  ) {
    this.connectionId = record.connectionId;
    this.sourceId = record.sourceId;
    this.profile = record.profile;
    this.caller = record.caller;
    this.params = record.params;
    if (record.authorizedUntil !== undefined) {
      this.authorizedUntil = new Date(record.authorizedUntil);
      this.watchDeadline(record.authorizedUntil);
    }
  }

  get signal() {
    return this.abort.signal;
  }

  get bufferedAmount() {
    return this.link.bufferedAmount;
  }

  private watchDeadline(deadline: number) {
    // Longer timers overflow and fire immediately.
    this.deadline = setTimeout(() => {
      if (Date.now() >= deadline) void this.end("token_expiry");
      else this.watchDeadline(deadline);
    }, Math.min(Math.max(0, deadline - Date.now()), MAX_TIMEOUT_MS));
  }

  /** The link can carry messages. */
  connected() {
    if (this.open || this.closing) return;
    this.open = true;
    this.run(this.handlers.onConnect?.bind(this.handlers, this), () => this.close());
    this.flushObservation();
  }

  receive(data: string | Uint8Array) {
    if (!this.open || this.closing) return;
    if (typeof data !== "string") {
      this.run(this.handlers.onBinary?.bind(this.handlers, this, data));
      return;
    }
    let message;
    try {
      message = AppMessageSchema.parse(JSON.parse(data));
    } catch {
      console.warn(`[ext-realtime] Ignored an invalid message on ${this.sourceId}.`);
      return;
    }
    this.run(this.handlers.onApp?.bind(this.handlers, this, message.payload));
  }

  private run(handler?: () => void | Promise<void>, onError?: () => void) {
    void (async () => handler?.())().catch((error) => {
      console.error(`[ext-realtime] Handler error on ${this.sourceId}:`, error);
      onError?.();
    });
  }

  private send(message: ServerMessage) {
    if (this.open && !this.closing) this.link.send(JSON.stringify(message));
  }

  sendApp(payload: unknown) {
    this.send({ kind: "app", payload });
  }

  sendBinary(bytes: Uint8Array) {
    if (this.open && !this.closing) this.link.send(bytes);
  }

  publishObservation(content: ObservationContent[]) {
    const parsed = ObservationContentSchema.array().parse(content);
    this.publishState(() => parsed);
  }

  /** Like `publishObservation`, but the state is described only when it is sent. */
  publishState(describe: () => ObservationContent[]) {
    this.pending = describe;
    this.flushObservation();
  }

  private flushObservation(now = false) {
    if (!this.open || this.closing || !this.pending) return;
    const wait = this.lastObservationAt + OBSERVATION_INTERVAL_MS - Date.now();
    if (wait > 0 && !now) {
      this.observationTimer ??= setTimeout(() => {
        this.observationTimer = undefined;
        this.flushObservation();
      }, wait);
      return;
    }
    const describe = this.pending;
    this.pending = undefined;
    let content;
    try {
      content = describe();
    } catch (error) {
      console.error(`[ext-realtime] Could not describe the state of ${this.sourceId}:`, error);
      return;
    }
    const serialized = JSON.stringify(content);
    if (serialized === this.lastObservation) return;
    this.lastObservation = serialized;
    this.lastObservationAt = Date.now();
    this.send({ kind: "observation", seq: ++this.seq, content });
  }

  end(reason: EndReason) {
    if (reason === "source_ended") this.flushObservation(true);
    this.send({ kind: "ended", reason });
    return this.close();
  }

  close(): Promise<void> {
    // Closing the link reports back here, so `closing` must be set before that starts.
    this.closing ??= Promise.resolve().then(async () => {
      clearTimeout(this.deadline);
      clearTimeout(this.observationTimer);
      const results = await Promise.allSettled([
        (async () => this.link.close())(),
        (async () => this.handlers.onClose?.(this))(),
        (async () => this.onClosed())(),
      ]);
      for (const result of results) {
        if (result.status === "rejected") console.error(`[ext-realtime] Cleanup error on ${this.sourceId}:`, result.reason);
      }
    });
    this.abort.abort();
    return this.closing;
  }
}
