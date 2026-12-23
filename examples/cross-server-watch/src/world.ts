/**
 * What really happens to the machine, made from a seed. Only the lab and the scorer use this file. Each server process gets
 * its own part, as a sensor would, and nothing about the others. The host and the model get none of it.
 */
import { random } from "../../../evidence/src/lib/util.js";
import { FRAME_MS } from "./servers/rates.js";

export const KINDS = [
  "vibration-first", "light-first", "close-together", "same-moment", "light-only", "vibration-only", "nothing", "planned-work", "other-light",
] as const;
export type Kind = typeof KINDS[number];
export const CONDITIONS = ["clean", "clocks-wrong", "late-telemetry", "network-lost", "camera-refused", "short-server-memory"] as const;
export type Condition = typeof CONDITIONS[number];

export type Sound = "knocking" | "lower tone" | "unchanged";
export type Order = "vibration first" | "light first" | "only vibration" | "only light" | "neither" | "unknown";
export type Flag = "bearing" | "drive" | "inspection" | "none";

/** The question comes at the end. */
export const LENGTH_MS = 11_500;
export const HOST_KEEPS_MS = 30_000;

/** `offsetMs` is how far the server's clock really is from the true time. `errorMs` is what the server says about it. */
export interface ClockConfig { offsetMs: number; errorMs: number | null }
interface Common { seed: number; lengthMs: number; clock: ClockConfig; keepMs: number; /** What happens to the machine starts again after this time. */ loopMs?: number; /** Also send the state on the connection, so that a host can compare the two ways. */ observations?: boolean }
export interface CameraConfig extends Common {
  /** Position of the lamp that the installer told the server about. The other light is not in its settings. */
  lamp: { x: number; y: number };
  light?: { from: number; to: number; which: "lamp" | "other" };
  sound: { change: Sound; at: number; until?: number };
}
export interface TelemetryConfig extends Common { burst?: { from: number; to: number; peak: number }; lateUpToMs: number }
export interface MaintenanceConfig extends Common { workStartsAt?: number }

export interface Truth { order: Order; sound: Sound; flag: Flag; vibrationAt?: number; lightAt?: number; soundAt?: number }
export interface Scenario {
  id: string; seed: number; kind: Kind; condition: Condition;
  truth: Truth;
  /** The right answer for someone with every feed that the user allowed. */
  expected: { order: Order; sound: Sound; flag: Flag };
  camera: CameraConfig; telemetry: TelemetryConfig; maintenance: MaintenanceConfig;
  /** The host has no network between these times. */
  outage?: { from: number; to: number };
  refuseCamera: boolean;
}

/** The maintenance guide, which the maintenance server also gives to the model in words. */
export function rightFlag(order: Order, sound: Sound, plannedWork: boolean): Flag {
  if (plannedWork) return "none";
  if (sound === "unchanged" && (order === "only light" || order === "neither" || order === "only vibration")) return "none";
  if (order === "vibration first" && sound === "knocking") return "bearing";
  if (order === "light first" && sound === "lower tone") return "drive";
  return "inspection";
}

export function makeScenario(kind: Kind, condition: Condition, seed: number): Scenario {
  const next = random(seed * 7919 + KINDS.indexOf(kind) * 101 + CONDITIONS.indexOf(condition));
  const between = (low: number, high: number) => low + next() * (high - low);
  const first = between(3500, 5000);
  let vibrationAt: number | undefined;
  let lightAt: number | undefined;
  let change: Sound = "unchanged";
  const vibrationFirst = kind === "vibration-first" || kind === "planned-work" || kind === "other-light" || (kind === "close-together" && next() < 0.5);
  if (kind === "same-moment") {
    // Both start between the same two pictures, so nobody can tell which came first.
    const frame = Math.ceil(first / FRAME_MS) * FRAME_MS;
    vibrationAt = frame + between(25, 70);
    lightAt = frame + between(25, 70);
    change = "knocking";
  } else if (kind === "light-only") lightAt = first;
  else if (kind === "vibration-only") vibrationAt = first;
  else if (kind !== "nothing") {
    const gap = kind === "close-together" ? between(350, 450) : between(700, 1700);
    [vibrationAt, lightAt] = vibrationFirst ? [first, first + gap] : [first + gap, first];
    change = vibrationFirst ? "knocking" : "lower tone";
  }
  const soundAt = change === "unchanged" ? undefined : vibrationAt! + between(100, 400);
  const order: Order = kind === "same-moment" ? "unknown" : kind === "nothing" ? "neither" : lightAt === undefined ? "only vibration"
    : vibrationAt === undefined ? "only light" : vibrationAt < lightAt ? "vibration first" : "light first";
  const planned = kind === "planned-work";
  const refuseCamera = condition === "camera-refused";
  const seenOrder: Order = refuseCamera ? "unknown" : order;
  // Without a picture and with nothing else to see, there is still nothing to flag.
  const flag = refuseCamera && vibrationAt === undefined && change === "unchanged" ? "none" : rightFlag(seenOrder, change, planned);

  const wrong = condition === "clocks-wrong";
  const sign = next() < 0.5 ? -1 : 1;
  const clock = (size: number): ClockConfig => wrong ? { offsetMs: Math.round(size), errorMs: null } : { offsetMs: Math.round(between(-40, 40)), errorMs: 50 };
  const keepMs = condition === "short-server-memory" ? 3000 : 60_000;
  const common = { seed, lengthMs: LENGTH_MS + 5000, keepMs };
  const start = Math.min(vibrationAt ?? first, lightAt ?? first);
  return {
    id: `${kind}/${condition}/${seed}`, seed, kind, condition,
    truth: { order, sound: change, flag: rightFlag(order, change, planned), vibrationAt, lightAt, soundAt },
    expected: { order: seenOrder, sound: change, flag },
    camera: {
      ...common, clock: clock(-sign * between(300, 700)),
      lamp: { x: 24 + 2 * Math.floor(next() * 20), y: 16 + 2 * Math.floor(next() * 10) },
      ...(lightAt !== undefined && { light: { from: lightAt, to: lightAt + between(3000, 5000), which: kind === "other-light" ? "other" as const : "lamp" as const } }),
      sound: { change, at: soundAt ?? Infinity },
    },
    telemetry: {
      ...common, clock: clock(sign * between(1200, 2500)), lateUpToMs: condition === "late-telemetry" ? 2500 : 0,
      ...(vibrationAt !== undefined && { burst: { from: vibrationAt, to: vibrationAt + between(600, 1600), peak: between(6, 9) } }),
    },
    maintenance: { ...common, clock: { offsetMs: 0, errorMs: 50 }, ...(planned && { workStartsAt: 2000 }) },
    ...(condition === "network-lost" && { outage: { from: start - 800, to: start + 2200 } }),
    refuseCamera,
  };
}
