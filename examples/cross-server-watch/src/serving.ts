/** Runs the three servers on fixed ports until the program is stopped. */
import { Lab, type ServerName } from "./lab.js";
import { KINDS, makeScenario, type Kind } from "./world.js";

const PORTS = { camera: 3121, telemetry: 3122, maintenance: 3123 };

/** `every` is in seconds. With it, the same incident comes again and again. */
export async function serve({ kind, seed, every }: { kind: string; seed: number; every?: number }): Promise<Record<ServerName, string>> {
  if (!KINDS.includes(kind as Kind)) throw new Error(`--kind is one of: ${KINDS.join(", ")}.`);
  if (every !== undefined && !(every >= 30 && every <= 600)) throw new Error("--every is a number of seconds from 30 to 600.");
  const laterMs = every ? 10_000 : 30_000;
  const later = <T extends { from: number; to: number }>(span: T | undefined) => span && { ...span, from: span.from + laterMs, to: span.to + laterMs };
  const { camera, telemetry, maintenance } = makeScenario(kind as Kind, "clean", seed);
  const common = { keepMs: 600_000, observations: true, ...(every ? { lengthMs: 86_400_000, loopMs: every * 1000 } : { lengthMs: 60_000 }) };
  const soundAt = camera.sound.at + laterMs;

  const lab = await Lab.start();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { lab.close(); process.exit(0); });
  const ports = await lab.prepare({
    // When it repeats, the sound goes back to normal in between, so that there is something to hear again.
    camera: { ...camera, ...common, light: later(camera.light), sound: { ...camera.sound, at: soundAt, ...(every && { until: soundAt + 9000 }) } },
    telemetry: { ...telemetry, ...common, burst: later(telemetry.burst) },
    maintenance: { ...maintenance, ...common, ...(maintenance.workStartsAt !== undefined && { workStartsAt: maintenance.workStartsAt + laterMs }) },
  }, PORTS);
  lab.begin(Date.now() + 100);
  return Object.fromEntries(Object.entries(ports).map(([name, port]) => [name, `http://127.0.0.1:${port}/mcp`])) as Record<ServerName, string>;
}
