/** What a careful sender over TCP does on a slow link. libwebrtc has its own version of all of this. */

/** Picks a video version from how much later than usual frames arrive. */
export class Ladder {
  level: number;
  private least = Infinity;
  /** Lateness of the last second. Its median rises when the link is too slow, not when one packet is sent again. */
  private recent: number[] = [];
  private calmSince: number | undefined;
  private changedAt = -Infinity;
  private raisedAt = -Infinity;
  private hold = 2000;
  constructor(private readonly levels: number, start: number) { this.level = start; }

  /** `delayMs` is from capture, or from sending, to arrival. Only its change matters. */
  seen(delayMs: number, now: number): void {
    this.least = Math.min(this.least, delayMs);
    this.recent = [...this.recent, delayMs - this.least].slice(-10);
    const late = [...this.recent].sort((a, b) => a - b)[Math.floor(this.recent.length / 2)]!;
    if (late > 100) this.calmSince = undefined;
    else this.calmSince ??= now;
    if (late > 200 && now - this.changedAt > 1000) {
      if (now - this.raisedAt < 4000) this.hold = Math.min(16_000, this.hold * 2); // That rise was a mistake.
      this.drop(now);
    } else if (this.calmSince !== undefined && now - this.calmSince > this.hold && now - this.changedAt > this.hold && this.level < this.levels - 1) {
      this.level += 1;
      this.changedAt = this.raisedAt = now;
    }
  }
  drop(now: number): void {
    this.level = Math.max(0, this.level - 1);
    this.changedAt = now;
    this.recent = [];
    this.calmSince = undefined;
  }
}

/** Limits how many messages may be waiting for an answer, so that a slow link does not fill with old ones. */
export class Window {
  inFlight = 0;
  private limit: number;
  private least = Infinity;
  private recent: number[] = [];
  constructor(private readonly most: number) { this.limit = most; }
  get open(): boolean { return this.inFlight < Math.floor(this.limit); }
  sent(): void { this.inFlight += 1; }
  answered(tookMs: number): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.least = Math.min(this.least, tookMs);
    // The median, because one lost packet delays one answer, but a slow link delays them all.
    this.recent = [...this.recent, tookMs].slice(-7);
    const usual = [...this.recent].sort((a, b) => a - b)[Math.floor(this.recent.length / 2)]!;
    this.limit = usual > this.least + 150 ? Math.max(1, this.limit * 0.7) : Math.min(this.most, this.limit + 0.25);
  }
  failed(): void { this.inFlight = Math.max(0, this.inFlight - 1); }
}
