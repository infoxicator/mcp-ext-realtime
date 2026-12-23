import type { Sample, Target } from "./protocol.js";

type Instruction = { id: number; status: string; target?: Target; held: number };

export type Cue = "in" | "out" | "tick" | "done";

/**
 * Tells the driver by ear, with no model in between, how they are doing on the target the agent set.
 * It works from the readings as they arrive, so a cue comes within a reading of what the car did.
 */
export class Cues {
  private instruction: Instruction | null = null;
  private inside = false;

  /** `progress` goes from 0 to 1 while the driver holds the target. */
  constructor(private readonly play: (cue: Cue, progress: number) => void) {}

  status(next: Instruction | null) {
    const before = this.instruction;
    const same = before?.id === next?.id;
    this.instruction = next;
    if (!same) this.inside = false;
    if (!next?.target || !same || before?.status !== "active") return;
    if (next.status === "done") return this.play("done", 1);
    if (next.status === "active" && Math.floor(next.held * 2) > Math.floor(before.held * 2)) this.play("tick", next.held / next.target.seconds);
  }

  tick(sample: Sample) {
    const { instruction } = this;
    if (instruction?.status !== "active" || !instruction.target) return;
    const { signal, min, max } = instruction.target;
    const value = sample[signal];
    const inside = value !== null && value >= min && value <= max;
    if (inside !== this.inside) this.play(inside ? "in" : "out", 0);
    this.inside = inside;
  }
}

/** Short tones, so that they do not get in the way of the agent's voice. */
export class Tones {
  private context?: AudioContext;
  on = true;

  /** Browsers allow sound only after the user did something in the view. */
  unlock() {
    this.context ??= new AudioContext();
    if (this.context.state === "suspended") void this.context.resume();
  }

  readonly play = (cue: Cue, progress: number) => {
    if (!this.on || this.context?.state !== "running") return;
    if (cue === "in") this.tone(660, 0, 0.09);
    else if (cue === "out") this.tone(220, 0, 0.22);
    else if (cue === "tick") this.tone(660 + 440 * progress, 0, 0.06);
    else [880, 1_175, 1_568].forEach((frequency, index) => this.tone(frequency, index * 0.09, 0.14));
  };

  private tone(frequency: number, after: number, seconds: number) {
    const context = this.context!;
    const start = context.currentTime + after;
    const oscillator = context.createOscillator();
    const volume = context.createGain();
    oscillator.frequency.value = frequency;
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.16, start + 0.01);
    volume.gain.exponentialRampToValueAtTime(0.001, start + seconds);
    oscillator.connect(volume).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + seconds);
  }
}
