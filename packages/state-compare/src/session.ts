import { followState, type FollowedState, type LiveState } from "@mcp-realtime/ext-realtime/client";
import type { RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import { Client } from "@modelcontextprotocol/client";
import { StateLedger, type StateWay } from "./ledger.js";
import { DelayLine, measuredTransport } from "./link.js";

export interface CompareOptions {
  /** The source's MCP server. */
  url: string;
  source: RealtimeSource;
  /** The open connection that observations arrive on. */
  connection: LiveState;
  /** Simulated round trip in milliseconds, for both sides. */
  delay?: number;
}

/** The ways this source can give a model its state. Observations need a connection. */
export function offeredWays({ stateResource, data }: RealtimeSource): StateWay[] {
  return [...(stateResource ? ["resource" as const] : []), ...(data?.includes("observations") ? ["observations" as const] : [])];
}

/**
 * Follows the same source both ways at once. The resource gets an MCP client of its own, so that its
 * messages can be counted and delayed without touching the rest of the host.
 */
export class StateComparison {
  readonly ledger = new StateLedger();
  delay: number;
  private readonly roundTrip = () => this.delay;
  private readonly resourceLine = { up: new DelayLine(this.roundTrip), down: new DelayLine(this.roundTrip) };
  private readonly observationLine = new DelayLine(this.roundTrip);
  private readonly client = new Client({ name: "mcp-realtime-state-compare", version: "0.1.0" }, { versionNegotiation: { mode: "auto" } });
  private readonly reads = new Set<unknown>();
  private readonly stops: Array<() => void> = [];
  private followed?: FollowedState;

  private constructor(private readonly options: CompareOptions) {
    this.delay = options.delay ?? 0;
  }

  /** Resolves when both sides have their first state. Totals start from there. */
  static async start(options: CompareOptions, signal?: AbortSignal): Promise<StateComparison> {
    const comparison = new StateComparison(options);
    try {
      await comparison.begin(signal);
      return comparison;
    } catch (error) {
      await comparison.close();
      throw error;
    }
  }

  /** Why the resource can no longer be followed, if it cannot. */
  get stopped(): string | undefined {
    return this.followed?.state === "closed" ? this.followed.error?.message ?? "The subscription ended." : undefined;
  }

  private async begin(signal?: AbortSignal) {
    const { url, source, connection } = this.options;
    const { ledger } = this;
    const receive = (observation: NonNullable<LiveState["observation"]>) => {
      ledger.message("observations", "received", observation);
      this.observationLine.pass(() => ledger.update("observations", observation.content));
    };
    this.stops.push(connection.onObservation(receive));
    if (connection.observation) receive(connection.observation);

    const transport = measuredTransport(new URL(url), this.resourceLine, (direction, message) => this.count(direction, message));
    await this.client.connect(transport, { signal });
    const followed = this.followed = await followState(this.client, source, { signal });
    const update = () => { if (followed.observation) ledger.update("resource", followed.observation.content); };
    this.stops.push(followed.onObservation(update));
    update();
    await this.first(signal);
    ledger.reset();
  }

  /** Only the messages of an update: the notification, the read and its result. */
  private count(direction: "sent" | "received", message: unknown) {
    const { id, method } = message as { id?: unknown; method?: string };
    if (method === "resources/read") this.reads.add(id);
    else if (method !== "notifications/resources/updated" && (method || !this.reads.delete(id))) return;
    this.ledger.message("resource", direction, message);
  }

  private first(signal?: AbortSignal): Promise<void> {
    const ready = () => Object.values(this.ledger.read().sides).every(({ content }) => content);
    return new Promise((resolve, reject) => {
      const check = () => {
        if (!ready()) return;
        finish();
        resolve();
      };
      const fail = () => {
        finish();
        reject(signal?.aborted ? signal.reason : new Error("The source sent no observation."));
      };
      const timer = setTimeout(fail, 5_000);
      const remove = this.ledger.onChange(check);
      const finish = () => {
        clearTimeout(timer);
        remove();
        signal?.removeEventListener("abort", fail);
      };
      signal?.addEventListener("abort", fail, { once: true });
      check();
    });
  }

  async close(): Promise<void> {
    for (const stop of this.stops) stop();
    await this.followed?.close();
    this.observationLine.close();
    await this.client.close();
    this.resourceLine.up.close();
    this.resourceLine.down.close();
  }
}
