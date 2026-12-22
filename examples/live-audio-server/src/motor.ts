import { FRAME, OpusSender, RATE } from "./audio.js";
import type { RtpPacket } from "werift";

export const MAX_RPM = 3_000;
/** Above this speed the simulated bearing knocks once per turn. */
const KNOCK_RPM = 2_400;
/** How fast the motor speeds up and slows down. */
const RPM_PER_SECOND = 1_500;

/** Makes the sound of the motor, one frame at a time. */
export class MotorSound {
  private turn = 0;
  private sinceKnock = 1;

  constructor(private rpm = 0) {}

  frame(targetRpm: number): Int16Array {
    return Int16Array.from({ length: FRAME }, () => {
      const step = RPM_PER_SECOND / RATE;
      this.rpm += Math.max(-step, Math.min(step, targetRpm - this.rpm));
      const before = this.turn;
      this.turn = (this.turn + this.rpm / 60 / RATE) % 1;
      if (this.turn < before && this.rpm > KNOCK_RPM) this.sinceKnock = 0;
      this.sinceKnock += 1 / RATE;
      const speed = Math.min(1, this.rpm / 600);
      const hum = [2, 4, 6, 12].reduce((sum, harmonic, i) => sum + Math.sin(2 * Math.PI * harmonic * this.turn) / (i + 1.5), 0);
      const knock = Math.exp(-this.sinceKnock * 180) * Math.sin(2 * Math.PI * 900 * this.sinceKnock);
      return 32767 * speed * (0.12 * hum + 0.03 * (Math.random() * 2 - 1) + 0.5 * knock);
    });
  }
}

/** One simulated motor, shared by everyone. It keeps running when nobody listens. */
export class Motor {
  private rpm = 1_200;
  private changedBy = "";
  private readonly listeners = new Set<(packet: RtpPacket) => void>();
  private readonly watchers = new Set<() => void>();
  private timer?: ReturnType<typeof setInterval>;
  private sender?: OpusSender;

  setSpeed(rpm: number): { ok: boolean; text: string } {
    if (rpm < 0 || rpm > MAX_RPM) {
      return { ok: false, text: `The motor accepts 0 to ${MAX_RPM} rpm, so its speed did not change. ${this.describe()}` };
    }
    if (rpm === this.rpm) return { ok: true, text: `The motor was already set to ${rpm} rpm. ${this.describe()}` };
    this.changedBy = ` It was changed from ${this.rpm} rpm.`;
    this.rpm = rpm;
    for (const changed of this.watchers) changed();
    return { ok: true, text: `The speed was changed. ${this.describe()}` };
  }

  /** The state in words. It leaves the condition of the motor to whoever listens: no sensor reports it. */
  describe(): string {
    return `${this.rpm === 0 ? "The simulated motor is stopped." : `The simulated motor is set to ${this.rpm} rpm.`}${this.changedBy} `
      + "It has no sensor for wear. Listen to judge its condition.";
  }

  onChange(changed: () => void) {
    this.watchers.add(changed);
    return () => { this.watchers.delete(changed); };
  }

  /** Two seconds of sound, for hosts that cannot listen live. */
  clip(seconds = 2): Int16Array {
    const sound = new MotorSound(this.rpm);
    const samples = new Int16Array(seconds * RATE);
    for (let at = 0; at < samples.length; at += FRAME) samples.set(sound.frame(this.rpm), at);
    return samples;
  }

  listen(onPacket: (packet: RtpPacket) => void) {
    this.listeners.add(onPacket);
    if (!this.timer) this.play();
    return () => {
      if (this.listeners.delete(onPacket) && this.listeners.size === 0) this.stop();
    };
  }

  private play() {
    const sender = this.sender = new OpusSender();
    const sound = new MotorSound(this.rpm);
    let next = performance.now();
    this.timer = setInterval(() => {
      const now = performance.now();
      if (now - next > 500) next = now; // The process was asleep. Don't send a burst.
      for (; next <= now; next += 20) {
        const packet = sender.packet(sound.frame(this.rpm));
        for (const listener of this.listeners) listener(packet);
      }
    }, 10);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.sender?.close();
    this.sender = undefined;
  }
}
