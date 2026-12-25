import { FRAME, RATE } from "./audio.js";
import type { Computer } from "./computer.js";

export const PLAYER = "Demo player";
const NOTES = [220, 277.18, 329.63, 440, 329.63, 277.18, 196, 246.94, 293.66, 392, 293.66, 246.94];
const NOTE_SECONDS = 0.25;
/** Once it crackles, there are this many crackles a second. */
const CRACKLES = 8;

/** One moment of a quiet tune. */
function tune(at: number): number {
  const into = at % NOTE_SECONDS;
  const pitch = NOTES[Math.floor(at / NOTE_SECONDS) % NOTES.length];
  const loudness = Math.min(1, into / 0.02, (NOTE_SECONDS - into) / 0.02);
  return 0.15 * loudness * (Math.sin(2 * Math.PI * pitch * at) + 0.3 * Math.sin(4 * Math.PI * pitch * at));
}

/**
 * A pretend music app, so that the example works without a Mac or a permission. Some seconds after it starts to play,
 * its sound begins to crackle until it is paused. It does not tell anyone: that can only be heard.
 */
export class Player implements Computer {
  private startedAt?: number;
  private crackleAfter = 0;

  constructor(private readonly onChange: () => void = () => {}, private readonly nextCrackle = () => 8 + Math.random() * 8) {
    this.play();
  }

  get playing() { return this.startedAt !== undefined; }
  /** When the crackle starts, on the `performance` clock. For tests and the comparison, never for the model. */
  get cracklesAt() { return this.startedAt === undefined ? undefined : this.startedAt + this.crackleAfter * 1000; }

  play() {
    if (this.playing) return false;
    this.startedAt = performance.now();
    this.crackleAfter = this.nextCrackle();
    this.onChange();
    return true;
  }

  pause() {
    if (!this.playing) return false;
    this.startedAt = undefined;
    this.onChange();
    return true;
  }

  async apps() { return [{ name: PLAYER, playing: this.playing }]; }

  async hear(_app: string, sound: (samples: Int16Array) => void) {
    let next = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      if (now - next > 500) next = now; // The process was asleep. Don't send a burst.
      for (; next <= now; next += 20) sound(this.frame(next));
    }, 10);
    return () => clearInterval(timer);
  }

  private frame(now: number): Int16Array {
    const { startedAt } = this;
    if (startedAt === undefined) return new Int16Array(FRAME);
    return Int16Array.from({ length: FRAME }, (_, i) => {
      const at = (now - startedAt) / 1000 + i / RATE;
      const crackling = at > this.crackleAfter && (at * CRACKLES) % 1 < 0.004 * CRACKLES;
      return 32767 * (tune(at) + (crackling ? 0.6 * (Math.random() * 2 - 1) : 0));
    });
  }
}
