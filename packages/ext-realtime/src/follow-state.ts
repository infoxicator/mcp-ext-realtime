import { ProtocolError, ProtocolErrorCode, SdkError, SdkErrorCode, type Client, type McpSubscription } from "@modelcontextprotocol/client";
import { Listeners } from "./listeners.js";
import type { Observation, ObservationContent, RealtimeConnectionState, RealtimeSource } from "./protocol.js";

const MIN_RETRY_MS = 500;
const MAX_RETRY_MS = 30_000;

/** The current state of a source, for the model. A `RealtimeConnection` has the same members, so a host can use either. */
export interface LiveState {
  readonly state: RealtimeConnectionState;
  /** The latest observation. Older ones are not kept. Give it to the model as untrusted content. */
  readonly observation?: Observation;
  /** Each returns a function that removes the listener. */
  onObservation(listener: (observation: Observation) => void): () => void;
  onStateChange(listener: (state: RealtimeConnectionState) => void): () => void;
  close(): Promise<void>;
}

export interface FollowedState extends LiveState {
  /** Why following stopped, if it was not the host's choice, such as access that was withdrawn. */
  readonly error?: Error;
}

// The client has one handler for each notification, so everything it follows shares this.
const updates = new WeakMap<Client, Listeners<string>>();

function updatesOf(client: Client): Listeners<string> {
  let listeners = updates.get(client);
  if (!listeners) {
    const created = listeners = new Listeners<string>();
    client.setNotificationHandler("notifications/resources/updated", ({ params }) => created.emit(params.uri));
    updates.set(client, created);
  }
  return listeners;
}

/** Trying again cannot help: the resource is gone or refused, or the client is not connected. */
function isFinal(error: unknown): boolean {
  if (error instanceof ProtocolError) {
    return error.code === ProtocolErrorCode.InvalidParams || error.code === ProtocolErrorCode.ResourceNotFound;
  }
  return error instanceof SdkError && error.code === SdkErrorCode.NotConnected;
}

class StateFollower implements FollowedState {
  state: RealtimeConnectionState = "open";
  observation?: Observation;
  error?: Error;
  private readonly observations = new Listeners<Observation>();
  private readonly states = new Listeners<RealtimeConnectionState>();
  private readonly abort = new AbortController();
  private readonly stopListening: () => void;
  private subscription?: McpSubscription;
  private started = 0;
  private applied = 0;

  constructor(private readonly client: Client, private readonly uri: string) {
    this.stopListening = updatesOf(client).add((changed) => {
      if (changed === uri) void this.read().catch((error) => this.failed(error));
    });
  }

  /** Subscribes, then reads. In that order, a change in between is not missed. */
  async subscribe(): Promise<McpSubscription> {
    const { signal } = this.abort;
    const subscription = await this.client.listen({ resourceSubscriptions: [this.uri] }, { signal });
    this.subscription = subscription;
    try {
      if (!subscription.honoredFilter.resourceSubscriptions?.includes(this.uri)) {
        throw new Error(`The server does not support subscribing to ${this.uri}.`);
      }
      await this.read();
    } catch (error) {
      void subscription.close();
      throw error;
    }
    return subscription;
  }

  async keepSubscribed(subscription: McpSubscription) {
    while (this.state === "open") {
      await subscription.closed;
      for (let delay = MIN_RETRY_MS; ; delay = Math.min(delay * 2, MAX_RETRY_MS)) {
        await this.wait(delay);
        if (this.state !== "open") return;
        try {
          subscription = await this.subscribe();
          break;
        } catch (error) {
          if (isFinal(error)) return this.finish(error as Error);
        }
      }
    }
  }

  private wait(delay: number) {
    const { signal } = this.abort;
    return new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, delay);
      signal.addEventListener("abort", done);
    });
  }

  private async read() {
    const read = ++this.started;
    let result;
    try {
      result = await this.client.readResource({ uri: this.uri }, { cacheMode: "bypass", signal: this.abort.signal });
    } catch (error) {
      // A newer read is on its way, so this one no longer matters.
      if (read < this.started) return;
      throw error;
    }
    if (this.state !== "open" || read < this.applied) return;
    this.applied = read;
    const content = result.contents.flatMap((item): ObservationContent[] => {
      if ("text" in item) return [{ type: "text", text: item.text }];
      return item.mimeType?.startsWith("image/") ? [{ type: "image", data: item.blob, mimeType: item.mimeType }] : [];
    });
    if (this.observation && JSON.stringify(content) === JSON.stringify(this.observation.content)) return;
    this.observation = { kind: "observation", seq: (this.observation?.seq ?? 0) + 1, content };
    this.observations.emit(this.observation);
  }

  /** The latest state could not be read. Subscribe and read again, unless that cannot help. */
  private failed(error: unknown) {
    if (isFinal(error)) this.finish(error as Error);
    else void this.subscription?.close();
  }

  private finish(error?: Error) {
    if (this.state === "closed") return;
    this.state = "closed";
    this.error = error;
    this.stopListening();
    this.abort.abort();
    this.states.emit("closed");
  }

  onObservation(listener: (observation: Observation) => void) { return this.observations.add(listener); }
  onStateChange(listener: (state: RealtimeConnectionState) => void) { return this.states.add(listener); }

  async close() {
    this.finish();
  }
}

/**
 * Follows a source's `stateResource` with a resource subscription, with or without a realtime connection.
 * Resolves with the first state, and subscribes again after a lost connection. Needs protocol 2026-07-28.
 *
 * This takes the client's `notifications/resources/updated` handler. A host must not set its own on the same client.
 */
export async function followState(
  client: Client,
  source: Pick<RealtimeSource, "stateResource">,
  options: { signal?: AbortSignal } = {},
): Promise<FollowedState> {
  if (!source.stateResource) throw new Error("This source has no state resource.");
  options.signal?.throwIfAborted();
  const follower = new StateFollower(client, source.stateResource);
  const onAbort = () => void follower.close();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  follower.onStateChange(() => options.signal?.removeEventListener("abort", onAbort));
  try {
    const subscription = await follower.subscribe();
    options.signal?.throwIfAborted();
    void follower.keepSubscribed(subscription);
    return follower;
  } catch (error) {
    await follower.close();
    throw error;
  }
}
