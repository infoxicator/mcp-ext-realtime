import { quote } from "@mcp-realtime/demo-state";
import type { RealtimeServerConnection, RealtimeSourceHandlers } from "@mcp-realtime/ext-realtime/server";
import type { Duplex } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { Elm327, openLink, poll, type Readings } from "./elm327.js";
import type { CarVideoFrameState } from "./car-sim-video.js";
import { RoadScenery } from "./road-scenery.js";
import {
  causes, driverCommandSchema, signals, simulatedFaults,
  type CarInfo, type CarMessage, type Cause, type DriverCommand, type Finding, type Instruction, type Sample, type SimulatedFault, type Target,
} from "./protocol.js";
import { SimulatedAdapter, SimulatedCar } from "./simulated-car.js";

const TICK_MS = 50;
/** The described state is made this often, and stays the same in between, so that every reader gets the same text. */
const DESCRIBE_MS = 500;
const ROW_SECONDS = 0.5;
const STATE_SECONDS = 10;
export const KEPT_SECONDS = 60;
const RETRY_MS = 2_000;
const HOT = 110;

export type TestOutcome = "done" | "declined" | "not_reached";
/** A target that is not held this long after it could have been is reported once, so that an agent that only gets Events is not left waiting. */
const NOT_REACHED_S = 12;

export interface DriveOptions {
  /** `tcp://…` or a serial device for a real car. Without it, the car is simulated. */
  link?: string;
  fault?: SimulatedFault;
  random?: () => number;
  /** Runs with each new description. */
  onState?: (text: string) => void;
  onWarning?: (warning: { kind: "engine_light" | "overheating"; second: number; detail: string }) => void;
  onTestFinished?: (test: { instruction: number; outcome: TestOutcome; second: number; readings: string }) => void;
}

const number = (value: number | null | undefined, digits = 0) => value == null ? "–" : value.toFixed(digits);
const defined = (values: Array<number | null>) => values.filter((value): value is number => value !== null);
const mean = (values: Array<number | null>) => {
  const known = defined(values);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
};
const ratio = ({ rpm, speed }: Pick<Sample, "rpm" | "speed">) => rpm !== null && speed !== null && speed >= 15 ? rpm / speed : null;

/** Half a second in each line. It keeps what an average would hide: the range of the engine speed and its sudden drops. */
export function table(samples: Sample[]): string {
  const rows = new Map<number, Sample[]>();
  for (const sample of samples) {
    const key = Math.floor(sample.t / ROW_SECONDS);
    rows.set(key, [...rows.get(key) ?? [], sample]);
  }
  let previous: number | null = null;
  const lines = [...rows].map(([key, row]) => {
    let drop = 0;
    for (const { rpm } of row) {
      if (rpm !== null && previous !== null) drop = Math.max(drop, previous - rpm);
      previous = rpm;
    }
    const rpms = defined(row.map(({ rpm }) => rpm));
    return [
      (key * ROW_SECONDS).toFixed(1), number(mean(row.map(({ speed }) => speed))),
      rpms.length ? `${number(Math.min(...rpms))}-${number(Math.max(...rpms))}` : "–", number(drop),
      number(mean(row.map(ratio)), 1), number(mean(row.map(({ throttle }) => throttle))),
      number(mean(row.map(({ load }) => load))), number(mean(row.map(({ trim }) => trim))),
      number(mean(row.map(({ coolant }) => coolant))), number(mean(row.map(({ volts }) => volts)), 1),
    ].join(" | ");
  });
  return ["second | km/h | rpm low-high | biggest rpm drop | rpm per km/h | throttle % | load % | short trim % | coolant C | volts", ...lines].join("\n");
}

/** One car, its driver and what an agent asks them to do. Everyone who opens the server shares it. */
export class Drive {
  private readonly connections = new Map<string, RealtimeServerConnection>();
  private car?: SimulatedCar;
  private info: CarInfo;
  private samples: Sample[] = [];
  private startedAt = performance.now();
  private codes: string[] = [];
  private felt: number[] = [];
  private instruction: Instruction | null = null;
  private instructionCount = 0;
  private reportedLate = 0;
  finding: Finding | null = null;
  private hot = false;
  private driven = 0;
  private obdDistance = 0;
  private scenery = new RoadScenery();
  private misfireFlashUntil = 0;
  private text = "";
  private describedAt = -Infinity;
  private reading?: AbortController;
  private readonly timer?: ReturnType<typeof setInterval>;

  constructor(private readonly options: DriveOptions = {}) {
    this.info = { kind: options.link ? "obd" : "simulated", link: "connecting" };
    if (!options.link) {
      let last = performance.now();
      this.timer = setInterval(() => {
        const now = performance.now();
        // Small steps keep the physics right after a late timer.
        for (let left = Math.min(0.5, (now - last) / 1_000); left > 0; left -= 0.02) this.car?.step(Math.min(left, 0.02));
        if (this.car?.running && this.abandoned) this.car.running = false;
        last = now;
      }, 20).unref();
    }
    this.begin(options.fault);
  }

  readonly handlers: RealtimeSourceHandlers = {
    onConnect: (connection) => {
      this.connections.set(connection.connectionId, connection);
      this.sync(connection);
      this.describeNow();
    },
    onApp: (connection, payload) => {
      const parsed = driverCommandSchema.safeParse(payload);
      try {
        if (!parsed.success) throw new Error("Unknown command or invalid fields.");
        if (parsed.data.type === "car:sync") this.sync(connection);
        else this.drive(parsed.data);
      } catch (error) {
        connection.sendApp({ type: "car:error", message: error instanceof Error ? error.message : String(error) } satisfies CarMessage);
      }
    },
    onClose: ({ connectionId }) => {
      this.connections.delete(connectionId);
      this.describeNow();
    },
  };

  close() {
    clearInterval(this.timer);
    this.reading?.abort();
  }

  get second(): number { return (performance.now() - this.startedAt) / 1_000; }

  // ==========================================================================
  // Reading the car
  // ==========================================================================

  private begin(fault?: SimulatedFault) {
    this.reading?.abort();
    const reading = this.reading = new AbortController();
    this.samples = [];
    this.codes = [];
    this.felt = [];
    this.instruction = null;
    this.finding = null;
    this.hot = false;
    this.driven = 0;
    this.obdDistance = 0;
    this.scenery = new RoadScenery();
    this.misfireFlashUntil = 0;
    this.startedAt = performance.now();
    if (!this.options.link) {
      const random = this.options.random ?? Math.random;
      this.car = new SimulatedCar(fault ?? simulatedFaults[Math.floor(random() * simulatedFaults.length)], random);
    }
    void this.read(reading.signal);
  }

  private async read(signal: AbortSignal) {
    while (!signal.aborted) {
      let elm: Elm327 | undefined;
      let link: Duplex | undefined;
      const stop = () => link?.destroy();
      try {
        this.setLink("connecting");
        link = this.car ? new SimulatedAdapter(this.car) : await openLink(this.options.link!);
        elm = new Elm327(link);
        signal.addEventListener("abort", stop, { once: true });
        await elm.start();
        if (signal.aborted) return;
        this.setLink("connected");
        await poll(elm, {
          hertz: 1_000 / TICK_MS, signal,
          onReadings: (readings) => this.record(readings),
          onCodes: (codes) => this.setCodes(codes),
        });
      } catch (error) {
        if (signal.aborted) return;
        this.setLink("lost", error instanceof Error ? error.message : String(error));
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS).unref());
      } finally {
        signal.removeEventListener("abort", stop);
        link?.destroy();
      }
    }
  }

  private setLink(link: CarInfo["link"], detail?: string) {
    if (this.info.link === "lost" && link === "connecting") return;
    this.info = { kind: this.info.kind, link, detail };
    this.announce();
  }

  private setCodes(codes: string[]) {
    const added = codes.filter((code) => !this.codes.includes(code));
    if (!added.length && codes.length === this.codes.length) return;
    this.codes = codes;
    if (added.length) this.options.onWarning?.({ kind: "engine_light", second: this.round(), detail: `Stored: ${added.join(", ")}` });
    this.announce();
  }

  private round() { return Math.round(this.second * 10) / 10; }

  private record(readings: Readings) {
    const previous = this.samples.at(-1);
    const sample: Sample = { t: Math.round(this.second * 1_000) / 1_000, ...readings };
    this.samples.push(sample);
    const old = this.samples.findIndex(({ t }) => t > sample.t - KEPT_SECONDS);
    if (old > 0) this.samples.splice(0, old);
    const elapsed = previous ? Math.min(1, sample.t - previous.t) : 0;
    if ((sample.speed ?? 0) > 3) this.driven += elapsed;
    this.obdDistance += ((sample.speed ?? 0) / 3.6) * elapsed;
    if (previous?.rpm != null && sample.rpm != null && previous.rpm - sample.rpm > 120 && (sample.load ?? 0) > 65) {
      this.misfireFlashUntil = performance.now() + 350;
    }

    const hot = (sample.coolant ?? 0) >= HOT || (this.hot && (sample.coolant ?? 0) > HOT - 5);
    if (hot && !this.hot) this.options.onWarning?.({ kind: "overheating", second: this.round(), detail: `Coolant ${number(sample.coolant)} C` });
    this.hot = hot;
    this.followTarget(sample, elapsed);

    const cockpit = this.car?.cockpit;
    if (cockpit) this.scenery.update(cockpit.distance, sample.speed ?? 0, sample.t);
    this.broadcast({ type: "car:tick", sample, cockpit });
    // Nobody hears of a parked simulated car that nobody drives.
    if (performance.now() - this.describedAt >= DESCRIBE_MS && !this.abandoned) this.describeNow();
  }

  private get abandoned(): boolean {
    return Boolean(this.car && !this.car.moving && !this.connections.size);
  }

  private followTarget(sample: Sample, elapsed: number) {
    const { instruction } = this;
    if (instruction?.status !== "active" || !instruction.target) return;
    const { signal, min, max, seconds } = instruction.target;
    const value = sample[signal];
    const before = instruction.held;
    instruction.held = value !== null && value >= min && value <= max ? before + elapsed : 0;
    if (sample.t - instruction.t > seconds + NOT_REACHED_S && this.reportedLate !== instruction.id && instruction.held < seconds) {
      this.reportedLate = instruction.id;
      this.finishTest(instruction, "not_reached");
    }
    if (instruction.held >= seconds) {
      instruction.status = "done";
      this.finishTest(instruction, "done");
      this.announce();
    } else if (Math.floor(before * 4) !== Math.floor(instruction.held * 4)) this.broadcast(this.status());
  }

  private finishTest(instruction: Instruction, outcome: TestOutcome) {
    if (!instruction.target) return;
    this.options.onTestFinished?.({
      instruction: instruction.id, outcome, second: this.round(), readings: this.readings(STATE_SECONDS),
    });
  }

  // ==========================================================================
  // The driver
  // ==========================================================================

  private drive(command: Exclude<DriverCommand, { type: "car:sync" }>) {
    if (command.type === "car:felt") {
      this.felt = [...this.felt.slice(-2), this.round()];
      return this.announce();
    }
    if (command.type === "car:decline") {
      const { instruction } = this;
      if (instruction?.status !== "active") throw new Error("The agent is not asking for anything now.");
      instruction.status = "declined";
      this.finishTest(instruction, "declined");
      return this.announce();
    }
    const { car } = this;
    if (!car) throw new Error("This is a real car. Drive it with its own pedals.");
    switch (command.type) {
      case "car:pedals": return car.press(command.throttle, command.brake);
      case "car:gear": return car.shift(command.gear);
      case "car:new":
        this.begin(command.fault);
        return this.announce();
    }
  }

  // ==========================================================================
  // The agent
  // ==========================================================================

  coach(text: string, target?: Target): Instruction {
    this.requireCar();
    if (this.finding) throw new Error("The diagnosis is finished. The driver can start another car.");
    const { instruction } = this;
    // An agent that thinks for a second can correct a driver who has just got it right. That would start their hold again.
    if (instruction?.status === "active" && instruction.held > 0 && target && isDeepStrictEqual(target, instruction.target)) {
      throw new Error(`Not shown, because the driver is doing it now: they have held it for ${instruction.held.toFixed(1)} s. Let them finish.`);
    }
    if (instruction?.status === "active") instruction.status = "replaced";
    this.instruction = { id: ++this.instructionCount, text, target, t: this.round(), status: "active", held: 0 };
    this.announce();
    return this.instruction;
  }

  diagnose(cause: Cause, evidence: string): Finding {
    this.requireCar();
    if (this.finding) throw new Error("This car already has a diagnosis. The driver can start another car.");
    if (this.driven < 5) throw new Error("The car has hardly been driven, so there is nothing to base a diagnosis on. Ask the driver to drive.");
    this.finding = { t: this.round(), cause, evidence, answer: this.car?.fault };
    if (this.instruction?.status === "active") this.instruction.status = "replaced";
    this.announce();
    return this.finding;
  }

  private requireCar() {
    if (this.info.link !== "connected") throw new Error(`The car is not connected${this.info.detail ? `: ${this.info.detail}` : "."}`);
    if (this.abandoned) throw new Error("Nobody is driving. The user has to open the car and drive it first.");
  }

  /** The last seconds as a table. */
  readings(seconds: number): string {
    const from = this.second - seconds;
    // Only whole rows, so that a line never changes after it was sent.
    const until = Math.floor(this.second / ROW_SECONDS) * ROW_SECONDS;
    return table(this.samples.filter(({ t }) => t >= Math.ceil(from / ROW_SECONDS) * ROW_SECONDS && t < until));
  }

  get rate(): number {
    const recent = this.samples.slice(-40);
    return recent.length > 1 ? (recent.length - 1) / Math.max(0.001, recent.at(-1)!.t - recent[0].t) : 0;
  }

  /** Current visual snapshot of the car for the live WebRTC video feed (never exposes gear or hidden fault). */
  videoState(): CarVideoFrameState {
    const now = this.samples.at(-1);
    const cockpit = this.car?.cockpit;
    const second = this.second;
    return {
      speed: now?.speed ?? 0,
      rpm: now?.rpm ?? 0,
      throttle: now?.throttle ?? 0,
      brake: cockpit?.brake ?? 0,
      load: now?.load ?? 0,
      coolant: now?.coolant ?? 88,
      distance: cockpit?.distance ?? this.obdDistance,
      grade: cockpit?.grade ?? 0,
      running: cockpit ? cockpit.running : (now?.rpm ?? 0) > 100,
      codes: this.codes,
      misfireFlash: performance.now() < this.misfireFlashUntil ? 1 : 0,
      second,
      roadObjects: cockpit ? this.scenery.objects(cockpit.distance, second) : [],
    };
  }

  /** What the driver sees and says, and the last ten seconds of the car. */
  describe(): string {
    if (!this.text) this.text = this.compose();
    return this.text;
  }

  private compose(): string {
    const { info, instruction, finding } = this;
    const name = info.kind === "obd" ? "Real car, read over OBD-II" : "Simulated car with one hidden fault, read over OBD-II";
    if (info.link !== "connected") return `${name}: ${info.link === "lost" ? `connection lost. ${quote(info.detail ?? "", 200)}` : "connecting."}`;
    if (this.abandoned) return `${name}: parked, and nobody is driving. Its fault shows only while someone drives it.`;
    const now = this.samples.at(-1);
    const lines = [
      `${name}. Second ${this.second.toFixed(1)} of this drive, ${this.rate.toFixed(0)} readings a second.`,
      `Now: ${number(now?.speed)} km/h, ${number(now?.rpm)} rpm, throttle ${number(now?.throttle)}%, load ${number(now?.load)}%, `
        + `fuel trim ${number(now?.trim)}% short and ${number(now?.longTrim)}% long, coolant ${number(now?.coolant)} C, ${number(now?.volts, 1)} V.`,
      ...(this.car && !this.car.running ? ["The engine is off. The driver has not started it yet."] : []),
      `Engine light: ${this.codes.length ? `ON, stored ${this.codes.join(", ")}` : "off"}.`,
    ];
    if (!instruction) lines.push("The driver has no instruction from you.");
    else {
      const { target } = instruction;
      const goal = target ? ` (${target.min} to ${target.max} ${signals[target.signal]} for ${target.seconds} s)` : "";
      const state = {
        active: target ? `held for ${instruction.held.toFixed(1)} s so far` : "shown now",
        done: "done", declined: "the driver can't do it now", replaced: "over",
      }[instruction.status];
      lines.push(`Your instruction ${instruction.id}, given at second ${instruction.t}: ${quote(instruction.text, 200)}${goal}: ${state}.`);
    }
    if (this.felt.length) lines.push(`The driver felt the problem at second ${this.felt.join(", ")}.`);
    if (finding) {
      const right = finding.answer && (finding.answer === finding.cause ? " That is right." : ` That is wrong. It was: ${causes[finding.answer]}.`);
      lines.push(`Diagnosis given: ${causes[finding.cause]}.${right ?? ""}`);
    }
    return [...lines, "", `The last ${STATE_SECONDS} seconds, newest last:`, this.readings(STATE_SECONDS)].join("\n");
  }

  // ==========================================================================
  // Telling everyone
  // ==========================================================================

  private describeNow() {
    this.describedAt = performance.now();
    this.text = this.compose();
    this.options.onState?.(this.text);
  }

  private sync(connection: RealtimeServerConnection) {
    connection.sendApp({ type: "car:history", samples: this.samples.slice(-600) } satisfies CarMessage);
    connection.sendApp(this.status());
  }

  private status(): CarMessage {
    const { info: car, codes, instruction, finding, felt } = this;
    return { type: "car:status", car, codes, instruction, finding, felt };
  }

  private announce() {
    this.broadcast(this.status());
    this.describeNow();
  }

  private broadcast(message: CarMessage) {
    for (const connection of this.connections.values()) {
      if (message.type !== "car:tick" || connection.bufferedAmount < 64 * 1024) connection.sendApp(message);
    }
  }
}
