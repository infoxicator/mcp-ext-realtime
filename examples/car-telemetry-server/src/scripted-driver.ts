import type { CarMessage, DriverCommand, Instruction } from "./protocol.js";

const REACTION_MS = 800;
const CONTROL_MS = 100;

/**
 * Drives the simulated car as a person would: reads each instruction, needs a moment to react, gets held up by traffic,
 * and does not dare to press the pedal to the floor until told a second time.
 */
export class ScriptedDriver {
  /** Seconds from the first pull, which is too gentle, until the driver is told so. */
  correctedAfter: number | undefined;
  private gentleSince: number | undefined;
  private gentleId: number | undefined;
  private speed = 0;
  private instruction: Instruction | null = null;
  private stopped = false;
  private pulling = 0;
  private slowUntil = 0;
  private trafficAt: number;
  private gear: number | "auto" = "auto";
  private readonly timer = setInterval(() => this.control(), CONTROL_MS);
  private readonly reactions = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly send: (command: DriverCommand) => void, private readonly random: () => number = Math.random) {
    this.trafficAt = this.nextTraffic();
  }

  private nextTraffic() { return performance.now() + 14_000 + 10_000 * this.random(); }

  receive(message: CarMessage) {
    if (message.type === "car:tick") {
      this.speed = message.sample.speed ?? 0;
    }
    if (message.type !== "car:status") return;
    const { instruction, finding } = message;
    if (this.gentleSince && this.correctedAfter === undefined && instruction?.id !== this.gentleId) {
      this.correctedAfter = (performance.now() - this.gentleSince) / 1_000;
    }
    const timer = setTimeout(() => {
      this.reactions.delete(timer);
      if (instruction?.id !== this.instruction?.id) this.pulling = 0;
      this.instruction = instruction?.status === "active" ? instruction : null;
      this.stopped = Boolean(finding);
    }, REACTION_MS);
    this.reactions.add(timer);
  }

  private control() {
    const now = performance.now();
    const target = this.instruction?.target;
    if (this.stopped || (target?.signal === "speed" && target.max < 5)) return this.press(0, this.speed > 1 ? 0.45 : 0.6);
    if (now > this.trafficAt) {
      this.slowUntil = now + 2_500;
      this.trafficAt = this.nextTraffic();
    }
    if (now < this.slowUntil) return this.press(0, this.speed > 20 ? 0.5 : 0);
    if (target?.signal !== "load") return this.cruise(50);
    // Up through the gears to 40, then into third for a second, then the pedal to the floor.
    if (this.pulling && (now - this.pulling > 9_000 || this.speed > 110)) this.pulling = 0;
    if (this.pulling) {
      this.shift(3);
      if (now - this.pulling < 1_500) return this.press(0.4, 0);
      this.gentleSince ??= now;
      this.gentleId ??= this.instruction!.id;
      return this.press(this.instruction!.id === this.gentleId ? 0.55 : 1, 0);
    }
    if (this.speed > 48) return this.press(0, 0.25);
    if (this.speed > 40) this.pulling = now;
    else this.shift("auto");
    this.press(0.6, 0);
  }

  private cruise(speed: number) {
    this.shift("auto");
    const gap = speed - this.speed;
    this.press(Math.min(0.5, Math.max(0, 0.15 + gap * 0.05)), gap < -10 ? 0.3 : 0);
  }

  private press(throttle: number, brake: number) { this.send({ type: "car:pedals", throttle, brake }); }

  private shift(gear: number | "auto") {
    if (gear === this.gear) return;
    this.gear = gear;
    this.send({ type: "car:gear", gear });
  }

  close() {
    clearInterval(this.timer);
    for (const timer of this.reactions) clearTimeout(timer);
  }
}
