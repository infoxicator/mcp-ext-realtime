import { Duplex } from "node:stream";
import { PIDS, type Reading, type Readings } from "./elm327.js";
import type { Cockpit, SimulatedFault } from "./protocol.js";

const GEARS = [0, 3.5, 2, 1.35, 1, 0.8];
const FINAL_DRIVE = 4;
const WHEEL_M = 0.3;
const MASS_KG = 1_200;
const IDLE_RPM = 800;
const MAX_RPM = 6_200;
const DEAD_MAN_MS = 1_000;
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const approach = (value: number, target: number, rate: number, dt: number) => value + (target - value) * (1 - Math.exp(-rate * dt));

/**
 * A small petrol car with one fault. Each fault shows only in the right conditions, as in a real car:
 * a leak matters at idle, a weak pump and a worn clutch under load, a dead fan when standing still.
 */
export class SimulatedCar {
  private speed = 0;
  private rpm = IDLE_RPM;
  private gear = 1;
  private manual: number | undefined;
  private throttle = 0;
  private brake = 0;
  private pedals = { throttle: 0, brake: 0, at: -Infinity };
  private coolant = 88;
  private fan = false;
  private slip = 0;
  private trim = 0;
  private distance = 0;
  private shiftedAt = -Infinity;
  private time = 0;
  private leanFor = 0;
  private misfires = 0;
  private dip = 0;
  /** Off until somebody drives. A dead fan or an air leak would show by itself while the car waits for its driver. */
  running = false;
  private readonly stored = new Set<string>();

  constructor(readonly fault: SimulatedFault, private readonly random: () => number = Math.random) {}

  press(throttle: number, brake: number) {
    this.pedals = { throttle, brake, at: performance.now() };
    if (throttle > 0) this.running = true;
  }

  shift(gear: number | "auto") {
    this.manual = gear === "auto" ? undefined : gear;
    if (gear !== "auto") this.setGear(gear);
  }

  get codes(): string[] { return [...this.stored]; }

  get cockpit(): Cockpit {
    const { gear, throttle, brake, distance } = this;
    return { gear, automatic: this.manual === undefined, throttle, brake, distance, grade: this.grade, running: this.running };
  }

  get moving(): boolean { return this.speed > 0.3; }

  /** Gentle hills. */
  private get grade() {
    return 0.025 * Math.sin(this.distance / 260) + 0.012 * Math.sin(this.distance / 97);
  }

  private setGear(gear: number) {
    if (gear === this.gear) return;
    this.gear = gear;
    this.shiftedAt = this.time;
  }

  private coupledRpm(gear = this.gear) {
    return this.speed / (2 * Math.PI * WHEEL_M) * 60 * GEARS[gear] * FINAL_DRIVE;
  }

  private chooseGear() {
    if (this.manual !== undefined || this.time - this.shiftedAt < 0.9) return;
    const rpm = this.coupledRpm();
    if (this.gear < 5 && rpm > 1_900 + 3_300 * this.throttle ** 1.5) this.setGear(this.gear + 1);
    else if (this.gear > 1 && rpm < 1_150 + 1_300 * this.throttle ** 2) this.setGear(this.gear - 1);
  }

  step(dt: number) {
    if (!this.running) return;
    this.time += dt;
    const held = performance.now() - this.pedals.at < DEAD_MAN_MS;
    this.throttle = approach(this.throttle, held ? this.pedals.throttle : 0, 14, dt);
    this.brake = approach(this.brake, held ? this.pedals.brake : 0, 14, dt);
    this.chooseGear();

    const { fault, throttle, gear } = this;
    const load = this.load;
    const demand = this.rpm * load / 100;
    const starved = fault === "weak_fuel_pump" ? clamp((demand - 1_500) / 900) : 0;
    this.dip = 0;
    if (fault === "ignition_misfire" && load > 70 && this.rpm > 2_100 && this.random() < 0.22) {
      this.dip = 140 + 160 * this.random();
      this.misfires += 1;
    }

    const wide = clamp(throttle * 1.15);
    let torque = wide * (112 + 38 * Math.exp(-(((this.rpm - 3_400) / 1_800) ** 2))) - 14 - this.rpm * 0.004;
    torque *= 1 - 0.22 * starved - (this.dip ? 0.35 : 0);
    if (this.rpm > MAX_RPM) torque = -30;

    const wornClutch = fault === "slipping_clutch" && gear >= 3 ? clamp((torque - 78) / 45) * 0.21 : 0;
    this.slip = approach(this.slip, wornClutch, wornClutch > this.slip ? 2.4 : 5, dt);

    const engaged = gear > 0;
    let force = engaged ? torque * GEARS[gear] * FINAL_DRIVE * 0.9 / WHEEL_M * (1 - this.slip * 0.5) : 0;
    if (engaged && this.speed < 1.5 && force < 0) force = 0;
    const resistance = this.speed > 0.05 ? 141 + 0.39 * this.speed ** 2 : 0;
    const braking = this.brake * 8 * MASS_KG;
    const slope = this.speed > 0.05 ? MASS_KG * 9.81 * this.grade : 0;
    this.speed = Math.max(0, this.speed + (force - resistance - slope - braking) / MASS_KG * dt);
    this.distance += this.speed * dt;

    const coupled = this.coupledRpm() * (1 + this.slip);
    const pullingAway = IDLE_RPM + 2_000 * throttle;
    const freeRevving = IDLE_RPM + 5_000 * throttle;
    // The clutch slips on purpose when pulling away in a low gear.
    const target = !engaged ? freeRevving : Math.max(coupled, gear <= 2 ? pullingAway : IDLE_RPM);
    this.rpm = approach(this.rpm, clamp(target, IDLE_RPM - 60, MAX_RPM + 150), engaged ? 11 : 4, dt);

    const airflow = this.rpm / IDLE_RPM * (20 + load) / 42;
    const lean = fault === "vacuum_leak" ? 24 / airflow ** 0.95 : 21 * starved;
    this.trim = approach(this.trim, lean + (this.random() - 0.5) * 3, 2.2, dt);
    this.leanFor = this.trim > 12 ? this.leanFor + dt : Math.max(0, this.leanFor - dt);
    if (this.leanFor > 3) this.stored.add("P0171");
    if (this.misfires > 15) this.stored.add("P0300");
    if (this.coolant > 115) this.stored.add("P0217");

    if (fault !== "cooling_fan") this.fan = this.coolant > (this.fan ? 93 : 99);
    const thermostat = clamp((this.coolant - 86) / 7);
    this.coolant += dt * (0.75 + 1.9 * clamp(torque * this.rpm / 450_000)
      - thermostat * (0.2 + 0.17 * this.speed + (this.fan ? 2.6 : 0)));
    this.coolant = Math.min(this.coolant, 124);
  }

  private get load() {
    if (this.throttle < 0.02) return this.rpm > 1_300 ? 12 : 21;
    return clamp(20 + 82 * this.throttle ** 0.75, 0, 100);
  }

  /** What the engine's sensors say, before OBD-II rounds it. */
  get readings(): Record<Reading, number> {
    // The ignition is on, so the control unit answers.
    if (!this.running) return { rpm: 0, speed: 0, throttle: 12, load: 0, trim: 0, longTrim: 1.6, coolant: this.coolant, volts: 12.4 };
    return {
      rpm: this.rpm - this.dip + (this.random() - 0.5) * 14,
      speed: this.speed * 3.6,
      throttle: 12 + 80 * this.throttle,
      load: this.load + (this.random() - 0.5) * 2,
      trim: this.trim,
      longTrim: 1.6,
      coolant: this.coolant,
      volts: 14.1 + (this.random() - 0.5) * 0.1,
    };
  }
}

/** The bytes a control unit sends for a reading: the formulas in `PIDS`, backwards. */
const encoders: Record<Reading, (value: number) => number[]> = (() => {
  const one = (value: number) => [clamp(Math.round(value), 0, 255)];
  const two = (value: number) => { const word = clamp(Math.round(value), 0, 65_535); return [word >> 8, word & 255]; };
  return {
    rpm: (value) => two(value * 4), speed: one, throttle: (value) => one(value * 2.55), load: (value) => one(value * 2.55),
    trim: (value) => one(value * 1.28 + 128), longTrim: (value) => one(value * 1.28 + 128),
    coolant: (value) => one(value + 40), volts: (value) => two(value * 1_000),
  };
})();

const hex = (bytes: number[]) => bytes.map((value) => value.toString(16).toUpperCase().padStart(2, "0")).join("");
const codeBytes = (code: string) => {
  const word = parseInt(code.slice(1), 16) | "PCBU".indexOf(code[0]) << 14;
  return [word >> 8, word & 255];
};

/** Answers as an ELM327 would that is plugged into the simulated car, so one reader serves this and a real car. */
export class SimulatedAdapter extends Duplex {
  private typed = "";
  private echo = true;

  constructor(private readonly car: Pick<SimulatedCar, "codes"> & { readonly readings: Readings }) { super(); }

  override _read() {}

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void) {
    this.typed += chunk.toString("latin1");
    for (let end = this.typed.indexOf("\r"); end >= 0; end = this.typed.indexOf("\r")) {
      const command = this.typed.slice(0, end).replace(/\s/g, "").toUpperCase();
      this.typed = this.typed.slice(end + 1);
      const reply = this.answer(command);
      this.push(`${this.echo ? `${command}\r` : ""}${reply}\r\r>`);
      if (command === "ATE0") this.echo = false;
    }
    done();
  }

  private answer(command: string): string {
    if (command === "ATZ") { this.echo = true; return "\r\rELM327 v1.5"; }
    if (command.startsWith("AT")) return "OK";
    if (command === "0100") return "SEARCHING...\r4100BE3FA813";
    if (command === "03") return this.codes(0x43, this.car.codes);
    if (command === "07") return this.codes(0x47, []);
    const reading = (Object.keys(PIDS) as Reading[]).find((name) => command === `01${hex([PIDS[name].pid])}`);
    const value = reading && this.car.readings[reading];
    return value == null ? "NO DATA" : `41${command.slice(2)}${hex(encoders[reading!](value))}`;
  }

  private codes(service: number, codes: string[]): string {
    const bytes = [service, codes.length, ...codes.flatMap(codeBytes)];
    if (bytes.length <= 7) return hex(bytes);
    const text = hex(bytes);
    const lines = [text.slice(0, 12), ...text.slice(12).match(/.{1,14}/g)!];
    return [bytes.length.toString(16).toUpperCase().padStart(3, "0"), ...lines.map((line, index) => `${(index % 16).toString(16).toUpperCase()}:${line}`)].join("\r");
  }
}
