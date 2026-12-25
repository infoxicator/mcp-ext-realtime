import type { Cause, Target } from "./protocol.js";

/**
 * Finds the simulated faults with fixed rules. It is not a model. It stands in for one, so that the demo works without
 * an API key, and so that ways to follow the car can be compared with the same agent in every run.
 * It reads the same text a model gets.
 */

interface Row { t: number; speed: number; drop: number; ratio: number; load: number; trim: number; coolant: number }

export type Action =
  | { tool: "car_coach_driver"; arguments: { text: string; target?: Target } }
  | { tool: "car_give_diagnosis"; arguments: { cause: Cause; evidence: string } };

const tests = {
  drive: { text: "Drive normally, at about 50 km/h.", target: { signal: "speed", min: 40, max: 60, seconds: 3 } },
  idle: { text: "Stop and let the engine idle.", target: { signal: "speed", min: 0, max: 1, seconds: 4 } },
  pull: { text: "Third gear. From 40 km/h, press the accelerator to the floor.", target: { signal: "load", min: 80, max: 101, seconds: 6 } },
  stand: { text: "Stop again and wait. I am watching the temperature.", target: { signal: "speed", min: 0, max: 1, seconds: 35 } },
} as const satisfies Record<string, { text: string; target: Target }>;
type Test = keyof typeof tests;
const harder = { ...tests.pull, text: "Further. Press it all the way to the floor." };
/** A second full-load test, in case traffic spoiled the first. */
const plan: Test[] = ["drive", "idle", "pull", "stand", "pull"];

export class ScriptedMechanic {
  private readonly rows = new Map<number, Row>();
  private step = -1;
  private instruction = 0;
  private outcome = "";
  private finished = false;
  private corrected = -1;
  private late = 0;
  /** The newest line when the last instruction was given. */
  private since = 0;

  /** Takes a state, or the readings of an event. */
  read(text: string): void {
    const [, id, outcome] = text.match(/^Your instruction (\d+), .*: (done|the driver can't do it now|over)\.$/m) ?? [];
    if (id) this.testFinished(Number(id), outcome);
    if (/^Diagnosis given:/m.test(text)) this.finished = true;
    for (const line of text.split("\n")) {
      const cells = line.split(" | ");
      if (cells.length !== 10 || !/^[\d.]+$/.test(cells[0])) continue;
      const [t, speed, , drop, ratio, , load, trim, coolant] = cells.map(Number);
      this.rows.set(t, { t, speed, drop, ratio, load, trim, coolant });
    }
  }

  testFinished(id: number, outcome: string): void {
    if (id !== this.instruction) return;
    if (outcome === "not_reached") this.late = id;
    else this.outcome = outcome;
  }

  get done(): boolean { return this.finished; }

  /** What to do now, or nothing while a test runs. */
  decide(): Action | undefined {
    if (this.finished) return undefined;
    const seen = this.diagnosis();
    if (seen) return { tool: "car_give_diagnosis", arguments: seen };
    if (this.step >= 0 && !this.outcome) {
      const late = this.late === this.instruction;
      if (plan[this.step] !== "pull" || this.corrected === this.step || !(late || this.halfHearted)) {
        this.late = 0;
        // Anything else that was not reached is asked for again.
        return late ? { tool: "car_coach_driver", arguments: tests[plan[this.step]] } : undefined;
      }
      this.corrected = this.step;
      return { tool: "car_coach_driver", arguments: harder };
    }
    if (!/declined|can't/.test(this.outcome)) this.step += 1;
    if (this.step >= plan.length) return { tool: "car_give_diagnosis", arguments: { cause: "no_fault", evidence: "Idle, full load and standing hot all looked normal." } };
    this.outcome = "";
    return { tool: "car_coach_driver", arguments: tests[plan[this.step]] };
  }

  /** The driver pulled, but not hard enough for the test: a second and a half at a steady part load, at speed. */
  private get halfHearted(): boolean {
    const gentle = [...this.rows.values()].filter(({ t, speed, load }) => t > this.since && speed > 42 && load > 60 && load < 80).map(({ t }) => t);
    return gentle.some((t) => gentle.includes(t + 0.5) && gentle.includes(t + 1));
  }

  /** Tells the mechanic how its action went. */
  acted(result: { structuredContent?: Record<string, unknown>; isError?: boolean }, action: Action): void {
    if (result.isError) {
      // It asks again in its next turn.
      if (action.tool === "car_coach_driver") this.outcome = "declined";
      return;
    }
    if (action.tool === "car_give_diagnosis") this.finished = true;
    else {
      this.instruction = Number(result.structuredContent?.instruction);
      this.since = Math.max(0, ...this.rows.keys());
    }
  }

  private diagnosis(): { cause: Cause; evidence: string } | undefined {
    const rows = [...this.rows.values()].sort((a, b) => a.t - b.t);
    const found = (cause: Cause, matching: Row[], count: number, what: (row: Row) => string) => matching.length >= count
      ? { cause, evidence: `${what(matching.at(-1)!)}, seconds ${matching[0].t} to ${matching.at(-1)!.t}.` } : undefined;
    const loaded = rows.filter(({ load }) => load >= 80);
    return found("vacuum_leak", rows.filter(({ speed, trim }) => speed < 3 && trim >= 14), 6, ({ trim }) => `Fuel trim is +${trim}% at idle`)
      ?? found("weak_fuel_pump", loaded.filter(({ trim, speed }) => trim >= 10 && speed > 15), 4, ({ trim }) => `Fuel trim climbs to +${trim}% at full load only`)
      ?? found("ignition_misfire", loaded.filter((row) => row.drop >= 110 && this.steady(row)), 4, ({ drop }) => `The engine speed drops by up to ${drop} rpm at full load`)
      ?? found("slipping_clutch", this.slipping(rows), 4, ({ ratio }) => `The engine turns ${ratio} rpm per km/h at full load, more than in the same gear before`)
      ?? found("cooling_fan", rows.filter(({ speed, coolant }) => speed < 3 && coolant >= 103), 2, ({ coolant }) => `Coolant reaches ${coolant} C standing still, and is normal on the move`);
  }

  /** In one gear, before and after. The engine speed drops at every gear change, and that is no misfire. */
  private steady({ t, ratio }: Row): boolean {
    return [t - 0.5, t + 0.5].every((near) => Math.abs((this.rows.get(near)?.ratio ?? NaN) / ratio - 1) < 0.1);
  }

  /** Full load, with the engine turning faster than the same gear gives at light load. A gear change is a bigger step, and a shorter one. */
  private slipping(rows: Row[]): Row[] {
    // A gear is a ratio that stays the same for a second and a half.
    const gears = inARow(rows, ({ load, ratio }, first) => load < 75 && Math.abs(ratio / first.ratio - 1) < 0.02, 3).map(({ ratio }) => ratio);
    return inARow(rows, (row) => row.load >= 80 && gears.some((gear) => row.ratio / gear > 1.07 && row.ratio / gear < 1.22), 4);
  }
}

/** The lines that fit, where at least `count` of them follow each other. */
function inARow(rows: Row[], fits: (row: Row, first: Row) => boolean, count: number): Row[] {
  const runs: Row[][] = [];
  for (const row of rows) {
    const run = runs.at(-1);
    if (run?.length && row.t - run.at(-1)!.t === 0.5 && fits(row, run[0])) run.push(row);
    else runs.push(fits(row, row) ? [row] : []);
  }
  return runs.filter((run) => run.length >= count).flat();
}
