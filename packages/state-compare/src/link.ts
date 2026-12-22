import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

/** Round trips that can be simulated, in milliseconds. */
export const DELAYS = [0, 80, 200] as const;

/**
 * Holds every message back for half of the round trip, in order. Each side has its own, because each side
 * has its own connection, and all share the same `roundTrip`.
 */
export class DelayLine {
  private readyAt = 0;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly roundTrip: () => number) {}

  /** Runs `deliver` at once when there is no delay and nothing is waiting. */
  pass(deliver: () => void): void {
    const now = performance.now();
    this.readyAt = Math.max(this.readyAt, now + this.roundTrip() / 2);
    if (this.readyAt <= now) return deliver();
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      deliver();
    }, this.readyAt - now);
    this.timers.add(timer);
  }

  wait(): Promise<void> {
    return new Promise((resolve) => this.pass(resolve));
  }

  close(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}

type Transport = StreamableHTTPClientTransport;

/** The normal MCP transport, with every message reported and held back by the simulated delay. */
export function measuredTransport(
  url: URL, line: { up: DelayLine; down: DelayLine }, report: (direction: "sent" | "received", message: unknown) => void,
): Transport {
  const transport = new StreamableHTTPClientTransport(url);
  const send = transport.send.bind(transport);
  transport.send = async (message, options) => {
    report("sent", message);
    await line.up.wait();
    return send(message, options);
  };
  let onmessage: Transport["onmessage"];
  Object.defineProperty(transport, "onmessage", {
    configurable: true,
    get: () => onmessage,
    set: (handler: Transport["onmessage"]) => {
      onmessage = handler && ((message: Parameters<NonNullable<Transport["onmessage"]>>[0]) => {
        report("received", message);
        line.down.pass(() => handler(message));
      });
    },
  });
  return transport;
}
