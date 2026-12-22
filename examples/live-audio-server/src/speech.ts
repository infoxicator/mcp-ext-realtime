/** Samples per second that the analysis works on. */
export const SPEECH_RATE = 16_000;
const FRAME = SPEECH_RATE / 50;
const WINDOW = FRAME * 2;
const MIN_LAG = Math.floor(SPEECH_RATE / 350);
const MAX_LAG = Math.ceil(SPEECH_RATE / 80);
/** Quieter than this is never speech. */
const MIN_LEVEL = 0.004;
/** A pause inside a sentence is shorter than this. */
const PAUSE_FRAMES = 40;

const rms = (samples: ArrayLike<number>) => {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] ** 2;
  return Math.sqrt(sum / samples.length) / 32768;
};

/** How much the sound repeats at the pitch of a voice: near 1 for a vowel, near 0 for noise. */
function voicing(window: Int16Array): number {
  let best = 0;
  for (let lag = MIN_LAG; lag <= MAX_LAG; lag++) {
    let product = 0, a = 0, b = 0;
    for (let i = 0; i + lag < window.length; i++) {
      const x = window[i], y = window[i + lag];
      product += x * y;
      a += x * x;
      b += y * y;
    }
    best = Math.max(best, product / Math.sqrt(a * b || 1));
  }
  return best;
}

/**
 * Tells when someone speaks, and how loudly, from pitch and level. It does not recognise words, and other
 * sounds with a steady pitch, such as music or a hum, can count as a voice.
 */
export class SpeechDetector {
  private partial = new Int16Array(0);
  private window = new Int16Array(WINDOW);
  private floor = MIN_LEVEL;
  private voiced: boolean[] = [];
  private quietFrames = 0;
  private frames = 0;
  private levels: number[] = [];
  speaking = false;

  /** Seconds of the current speech, or of the last one. */
  get seconds() { return Math.max(0, this.frames - this.quietFrames) / 50; }

  /** How loud the speech is. Only a comparison: it depends on the microphone. */
  get loudness(): "quietly" | "at a normal level" | "loudly" {
    const level = this.levels.reduce((sum, value) => sum + value, 0) / (this.levels.length || 1);
    return level < 0.02 ? "quietly" : level < 0.15 ? "at a normal level" : "loudly";
  }

  /** Returns whether someone started or stopped speaking. */
  push(samples: Int16Array): "started" | "stopped" | undefined {
    const all = new Int16Array(this.partial.length + samples.length);
    all.set(this.partial);
    all.set(samples, this.partial.length);
    let change: "started" | "stopped" | undefined;
    let at = 0;
    for (; at + FRAME <= all.length; at += FRAME) change = this.frame(all.subarray(at, at + FRAME)) ?? change;
    this.partial = all.slice(at);
    return change;
  }

  private frame(frame: Int16Array): "started" | "stopped" | undefined {
    this.window.copyWithin(0, FRAME);
    this.window.set(frame, FRAME);
    const level = rms(frame);
    // Follows quiet quickly and noise slowly, so that it settles on the background.
    this.floor = level < this.floor ? level : this.floor + (level - this.floor) * 0.005;
    const voiced = level > Math.max(MIN_LEVEL, this.floor * 2) && voicing(this.window) > 0.6;
    this.voiced = [...this.voiced, voiced].slice(-10);
    if (voiced && this.speaking) this.levels = [...this.levels, level].slice(-50);

    if (!this.speaking) {
      if (this.voiced.filter(Boolean).length < 5) return;
      this.levels = [level];
      this.speaking = true;
      this.frames = this.voiced.length;
      this.quietFrames = 0;
      return "started";
    }
    this.frames++;
    this.quietFrames = voiced ? 0 : this.quietFrames + 1;
    if (this.quietFrames < PAUSE_FRAMES) return;
    this.reset();
    return "stopped";
  }

  /** Ends the current speech. Its length and loudness stay readable until the next one. */
  reset() {
    this.speaking = false;
    this.voiced = [];
  }
}
