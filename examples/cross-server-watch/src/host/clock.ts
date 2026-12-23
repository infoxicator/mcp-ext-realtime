/** How a server's clock relates to the host's, and how sure the host can be. */
export type ClockMode =
  /** From questions with a known send and receive time. */
  | "measured"
  /** Believes the server's times as they are. */
  | "stated"
  /** Ignores them and uses the moment the data arrived. */
  | "arrival";

export class ClockEstimate {
  private low = -Infinity;
  private high = Infinity;
  private statedErrorMs?: number | null;

  /** The server read its clock somewhere between the two host times. Every exchange can only narrow the answer. */
  exchange(sentAt: number, receivedAt: number, serverTime: number, errorMs?: number | null) {
    // One millisecond on each side, because both clocks are read in whole milliseconds.
    this.low = Math.max(this.low, serverTime - receivedAt - 1);
    this.high = Math.min(this.high, serverTime - sentAt + 1);
    if (this.low > this.high) [this.low, this.high] = [this.high, this.low]; // The clock was changed meanwhile.
    this.statedErrorMs = errorMs;
  }

  /** A server time as a host time. `plusMinusMs` is null when nothing is known about the difference. */
  toHost(serverTime: number, mode: ClockMode = "measured"): { at: number; plusMinusMs: number | null } {
    if (mode === "stated") return { at: serverTime, plusMinusMs: this.statedErrorMs ?? 0 };
    if (this.low > -Infinity && this.high < Infinity) {
      return { at: serverTime - (this.low + this.high) / 2, plusMinusMs: Math.ceil((this.high - this.low) / 2) };
    }
    return { at: serverTime, plusMinusMs: this.statedErrorMs ?? null };
  }

  toServer(hostTime: number, mode: ClockMode = "measured"): number {
    return hostTime + (0 - this.toHost(0, mode).at);
  }
}
