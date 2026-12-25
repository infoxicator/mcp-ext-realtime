import { downsample, RATE } from "./audio.js";

const LOW = 16_000;
const FRAME = LOW / 50;
const SHARP = 0.05;

/** A stand-in for a listener: notices two sharp noises within half a second. A model would judge the sound itself. */
export class CrackleDetector {
  private rest = new Int16Array(0);
  private frames = 0;
  private last = -Infinity;

  /** Takes sound at 48 or 16 kHz, and says whether it crackles. */
  push(samples: Int16Array, rate = RATE): boolean {
    const low = rate === LOW ? samples : downsample(samples, rate / LOW);
    const all = new Int16Array(this.rest.length + low.length);
    all.set(this.rest);
    all.set(low, this.rest.length);
    let at = 0, found = false;
    for (; at + FRAME <= all.length; at += FRAME, this.frames++) {
      let sum = 0;
      for (let i = at + 1; i < at + FRAME; i++) sum += (all[i] - all[i - 1]) ** 2;
      if (Math.sqrt(sum / FRAME) / 32768 < SHARP) continue;
      const apart = this.frames - this.last;
      if (apart > 1 && apart < 25) found = true;
      this.last = this.frames;
    }
    this.rest = all.slice(at);
    return found;
  }
}
