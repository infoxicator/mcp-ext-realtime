/**
 * Keeps the three servers running for an MCP client of your own, such as a coding agent. It then uses the servers' ordinary tools.
 *
 *   pnpm --filter @mcp-realtime/cross-server-watch serve [--kind <kind>] [--seed <n>]
 *
 * The incident starts about 35 seconds later, and the recordings can be read for ten minutes. Press Ctrl-C to stop.
 */
import { parseArgs } from "node:util";
import { Lab } from "./lab.js";
import { KINDS, makeScenario, type Kind } from "./world.js";

const { values: args } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"), options: { kind: { type: "string", default: "vibration-first" }, seed: { type: "string", default: "1" } },
});
if (!KINDS.includes(args.kind as Kind)) throw new Error(`--kind is one of: ${KINDS.join(", ")}.`);

const LATER_MS = 30_000;
const PORTS = { camera: 3121, telemetry: 3122, maintenance: 3123 };
const later = <T extends { from: number; to: number }>(span: T | undefined) => span && { ...span, from: span.from + LATER_MS, to: span.to + LATER_MS };
const { camera, telemetry, maintenance } = makeScenario(args.kind as Kind, "clean", Number(args.seed));
const common = { lengthMs: 60_000, keepMs: 600_000 };
const lab = await Lab.start();
process.once("SIGINT", () => { lab.close(); process.exit(0); });
process.once("SIGTERM", () => { lab.close(); process.exit(0); });
const ports = await lab.prepare({
  camera: { ...camera, ...common, light: later(camera.light), sound: { ...camera.sound, at: camera.sound.at + LATER_MS } },
  telemetry: { ...telemetry, ...common, burst: later(telemetry.burst) },
  maintenance: { ...maintenance, ...common, ...(maintenance.workStartsAt !== undefined && { workStartsAt: maintenance.workStartsAt + LATER_MS }) },
}, PORTS);
lab.begin(Date.now() + 100);
console.log(Object.entries(ports).map(([name, port]) => `${name.padEnd(12)} http://127.0.0.1:${port}/mcp`).join("\n"));
console.log(`\nAsk your agent after about 45 seconds: "Did the vibration of the press start before a light came on? What changed in the sound? Check the maintenance log and report an incident if its guide says so."`);
