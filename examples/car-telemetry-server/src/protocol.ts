import { z } from "zod";

export const APP_URI = "ui://car-telemetry/mcp-app.html";
export const CAR_SOURCE = "car-telemetry";
export const CAR_STATE_URI = "car-telemetry://drive/state";

/** Something the server knew in advance was worth a message: a stored code, or an engine that is too hot. */
export const WARNING_EVENT = "car.warning";
/** An instruction with a target was carried out, declined, or not reached in time. Has the readings. */
export const TEST_EVENT = "car.test_finished";
/** The state twice a second. It turns Events into a stream, so that they can be compared as one. */
export const READINGS_EVENT = "car.readings";

/** What the agent can conclude. A closed list, so that the simulator can say if it is right. */
export const causes = {
  vacuum_leak: "Air leak after the airflow sensor (a split vacuum hose)",
  weak_fuel_pump: "Weak fuel pump or blocked fuel filter",
  slipping_clutch: "Slipping clutch",
  cooling_fan: "Radiator fan does not run",
  ignition_misfire: "Ignition misfire under load (a failing coil or plug)",
  no_fault: "Nothing wrong found",
  other: "Something else",
} as const;
export type Cause = keyof typeof causes;
export const causeSchema = z.enum(Object.keys(causes) as [Cause, ...Cause[]]);

export const simulatedFaults = ["vacuum_leak", "weak_fuel_pump", "slipping_clutch", "cooling_fan", "ignition_misfire"] as const satisfies readonly Cause[];
export type SimulatedFault = (typeof simulatedFaults)[number];

export const signals = { speed: "km/h", rpm: "rpm", throttle: "% throttle", load: "% load" } as const;
export type Signal = keyof typeof signals;

export const targetSchema = z.object({
  signal: z.enum(Object.keys(signals) as [Signal, ...Signal[]]),
  min: z.number().min(0),
  max: z.number().max(10_000),
  seconds: z.number().min(0.5).max(60).describe("How long to hold it without a break."),
}).refine(({ min, max }) => min < max, "min must be below max.");
export type Target = z.infer<typeof targetSchema>;

const pedal = z.number().min(0).max(1);
/** What the driver's view sends. */
export const driverCommandSchema = z.discriminatedUnion("type", [
  /** Asks for the history and status again. A host can attach the view after the server sent them. */
  z.object({ type: z.literal("car:sync") }),
  /** Repeated while driving. The simulated car lets go of the pedals when they stop coming. */
  z.object({ type: z.literal("car:pedals"), throttle: pedal, brake: pedal }),
  /** 0 is neutral. "auto" lets the gearbox choose. */
  z.object({ type: z.literal("car:gear"), gear: z.union([z.literal("auto"), z.number().int().min(0).max(5)]) }),
  /** The driver felt the fault at this moment. */
  z.object({ type: z.literal("car:felt") }),
  /** The driver can't do what the agent asks now. */
  z.object({ type: z.literal("car:decline") }),
  /** Another simulated car. Without a fault, a random one, which nobody is told. */
  z.object({ type: z.literal("car:new"), fault: z.enum(simulatedFaults).optional() }),
]);
export type DriverCommand = z.infer<typeof driverCommandSchema>;

/** One round of readings. `t` is in seconds since the drive began. */
export interface Sample {
  t: number;
  speed: number | null;
  rpm: number | null;
  throttle: number | null;
  load: number | null;
  /** Short and long term fuel trim in %. Above zero, the engine adds fuel because it runs lean. */
  trim: number | null;
  longTrim: number | null;
  coolant: number | null;
  volts: number | null;
}

export interface Instruction {
  id: number;
  text: string;
  target?: Target;
  /** When it reached the driver. */
  t: number;
  status: "active" | "done" | "declined" | "replaced";
  /** How long the target has been held without a break, in seconds. */
  held: number;
}

export interface Finding {
  t: number;
  cause: Cause;
  evidence: string;
  /** What was really wrong. Only the simulator knows. */
  answer?: SimulatedFault;
}

export interface CarInfo {
  kind: "simulated" | "obd";
  link: "connecting" | "connected" | "lost";
  detail?: string;
}

/** What only the simulator knows. The driver sees it, and the agent does not, because OBD-II does not carry it. */
export interface Cockpit {
  gear: number;
  automatic: boolean;
  throttle: number;
  brake: number;
  distance: number;
  grade: number;
  /** The engine is off until the driver first accelerates. */
  running: boolean;
}

export type CarMessage =
  | { type: "car:tick"; sample: Sample; cockpit?: Cockpit }
  | { type: "car:status"; car: CarInfo; codes: string[]; instruction: Instruction | null; finding: Finding | null; felt: number[] }
  /** Sent to each new view, and when it asks. */
  | { type: "car:history"; samples: Sample[] }
  | { type: "car:error"; message: string };
