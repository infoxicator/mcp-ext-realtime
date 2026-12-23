/** Reads the times that a source sends about itself. The headless host and the browser host use the same code. */
import type { RealtimeConnection } from "@mcp-realtime/ext-realtime/client";
import { TIMED_DATA, TimedMessageSchema, type TimedMessage } from "../timed.js";
import type { ClockEstimate } from "./clock.js";

type Media = TimedMessage & { type: "timed/media" };
type Samples = TimedMessage & { type: "timed/samples" };

/** RTP timestamps have 32 bits and start again at 0. */
const rtpSince = (rtp: number, before: number) => ((rtp - before + 2 ** 31) % 2 ** 32 + 2 ** 32) % 2 ** 32 - 2 ** 31;

export class Timing {
  private readonly maps = new Map<string, Media>();
  private waiting: Array<() => void> = [];
  /** Whether the source agreed to say when its data was captured. */
  readonly timed: boolean;

  constructor(source: { interactions?: string[] }) { this.timed = source.interactions?.includes(TIMED_DATA) ?? false; }

  /** When this RTP timestamp was captured. Without the agreement, the host only knows when it arrived. */
  capturedAt(kind: string, rtp: number): number | undefined {
    const map = this.maps.get(kind);
    return map && map.capturedAt + rtpSince(rtp, map.rtp) / map.rate * 1000;
  }
  /** Media can come before the message that says what its times mean. */
  whenKnown(kind: string, work: () => void) {
    if (!this.timed || this.maps.has(kind)) work();
    else if (this.waiting.length < 200) this.waiting.push(work);
  }

  /** Asks the server for its clock every second, until the connection ends. */
  listen(connection: RealtimeConnection, clock: ClockEstimate, onSamples: (samples: Samples) => void) {
    if (!this.timed) return;
    const pings = new Map<number, number>();
    let id = 0;
    const ping = () => { pings.set(++id, Date.now()); connection.sendApp({ type: "timed/ping", id }); };
    connection.onApp((payload) => {
      const message = TimedMessageSchema.safeParse(payload).data;
      if (message?.type === "timed/clock" && pings.has(message.id)) {
        clock.exchange(pings.get(message.id)!, Date.now(), message.now, message.errorMs);
        pings.delete(message.id);
      } else if (message?.type === "timed/media") {
        this.maps.set(message.kind, message);
        const ready = this.waiting;
        this.waiting = [];
        for (const work of ready) work();
      } else if (message?.type === "timed/samples") onSamples(message);
    });
    ping();
    const timer = setInterval(ping, 1000);
    connection.onStateChange(() => clearInterval(timer));
  }
}
