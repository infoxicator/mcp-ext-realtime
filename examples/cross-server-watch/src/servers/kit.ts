/** What the three servers have in common as programs. They run as separate processes and share no memory, address or message. */
import type { AddressInfo } from "node:net";
import { startRealtimeMcpServer, type RealtimeRegistry, type StartRealtimeMcpServerOptions } from "@mcp-realtime/ext-realtime/server";
import type { ObservationContent } from "@mcp-realtime/ext-realtime/protocol";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ClockConfig } from "../world.js";
import { iso } from "../timed.js";

export interface Built {
  name: string;
  registry: RealtimeRegistry;
  createServer: () => McpServer;
  authenticate?: StartRealtimeMcpServerOptions["authenticate"];
  /** The machine starts at this true time. */
  begin: (startAt: number) => void;
}

/** What the parent may tell a server: its own settings, when the machine starts, and to stop. It learns nothing else. */
export type FromParent<T> = { config: T & { port?: number } } | { startAt: number } | { stop: true };

const timers = new Set<ReturnType<typeof setInterval>>();

/** Every new setting gives a new server, on a new port and with an empty memory, so that one process can serve one incident after another. */
export function runServer<T extends object>(build: (config: T) => Promise<Built>): void {
  let running: { built: Built; close: () => Promise<void> } | undefined;
  process.once("disconnect", () => process.exit(0));
  process.on("message", async (message: FromParent<T>) => {
    if ("startAt" in message) return running?.built.begin(message.startAt);
    if ("stop" in message) {
      for (const timer of timers) clearInterval(timer);
      timers.clear();
      const { close } = running!;
      running = undefined;
      await close();
      return process.send!({ stopped: true });
    }
    const built = await build(message.config);
    const server = await startRealtimeMcpServer({
      name: built.name, port: message.config.port ?? 0, host: "127.0.0.1", registry: built.registry, createMcpServer: built.createServer,
      authenticate: built.authenticate,
    });
    running = { built, close: server.close };
    process.send!({ port: (server.httpServer.address() as AddressInfo).port });
  });
}

/** Calls back for every `stepMs` of the machine's life, as soon as that moment has passed. */
export function play(startAt: number, stepMs: number, lengthMs: number, step: (index: number) => void) {
  let index = 0;
  const timer = setInterval(() => {
    for (; index * stepMs <= Date.now() - startAt && index * stepMs < lengthMs; index++) step(index);
    if (index * stepMs >= lengthMs) clearInterval(timer);
  }, Math.min(10, stepMs));
  timers.add(timer);
}

export class ServerClock {
  constructor(private readonly config: ClockConfig) {}
  now() { return Date.now() + this.config.offsetMs; }
  /** The time this server's clock showed at a true time. */
  at(trueTime: number) { return Math.round(trueTime + this.config.offsetMs); }
  get errorMs() { return this.config.errorMs; }
  stamp() { return { asOf: iso(this.now()), clockErrorMs: this.errorMs }; }
}

/** Longer than the 500 ms that the SDK waits between two updates, so that both ways send each state at once. */
const STATE_EVERY_MS = 600;

/**
 * What a source says about itself now. When it is also sent as observations, it is made at fixed times and not at each reading.
 * Every reader then gets the same text, whichever way it came, and a host can match the two.
 */
export class SourceState {
  private held?: ObservationContent[];

  constructor(private readonly clock: ServerClock, private readonly shared: boolean | undefined, private readonly changed: () => void,
    private readonly describe: () => { about: Record<string, unknown>; jpeg?: Buffer }) {
    if (shared) timers.add(setInterval(() => { this.held = this.make(); changed(); }, STATE_EVERY_MS));
  }

  read(): ObservationContent[] { return this.shared ? this.held ??= this.make() : this.make(); }
  /** Something new was measured. */
  measured() { if (!this.shared) this.changed(); }

  private make(): ObservationContent[] {
    const { about, jpeg } = this.describe();
    // `asOf` is for comparing clocks, so it must be the time of the reading. A state that was made earlier cannot give it.
    const text = this.shared ? JSON.stringify({ clockErrorMs: this.clock.errorMs, ...about }, null, 1) : JSON.stringify({ ...this.clock.stamp(), ...about });
    return [{ type: "text", text }, ...(jpeg ? [{ type: "image" as const, mimeType: "image/jpeg", data: jpeg.toString("base64") }] : [])];
  }
}

export interface Taped<T> { id: number; from: number; to: number; data: T }

/** What a server remembers of its own sensor. Numbered in the order it came in, which is not always the order it was captured. */
export class Tape<T> {
  private items: Array<Taped<T>> = [];
  private nextId = 1;
  constructor(private readonly clock: ServerClock, private readonly keepMs: number) {}

  add(from: number, to: number, data: T) {
    this.items.push({ id: this.nextId++, from, to, data });
    const oldest = this.clock.now() - this.keepMs;
    this.items = this.items.filter((item) => item.to >= oldest);
  }
  /** By number, for a host that asks for everything new, or by time. */
  read({ after, from = -Infinity, to = Infinity }: { after?: number; from?: number; to?: number }) {
    return after !== undefined ? this.items.filter(({ id }) => id > after)
      : this.items.filter((item) => item.to >= from && item.from <= to).sort((a, b) => a.from - b.from);
  }
  get cursor() { return this.nextId - 1; }
  get oldest() { return this.items.length ? Math.min(...this.items.map(({ from }) => from)) : undefined; }
}

export const parseTime = (text: string | undefined) => {
  if (text === undefined) return undefined;
  const at = Date.parse(text);
  if (Number.isNaN(at)) throw new Error(`"${text}" is not a time. Use ISO 8601, such as 2026-01-31T09:30:15.250Z.`);
  return at;
};
