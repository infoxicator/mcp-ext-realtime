/**
 * Keeps the three servers running for an MCP client of your own, such as a coding agent. It then uses the servers' ordinary tools.
 *
 *   pnpm --filter @mcp-realtime/cross-server-watch serve [--kind <kind>] [--seed <n>] [--every <seconds>]
 *
 * The incident starts about 35 seconds later, and the recordings can be read for ten minutes. Press Ctrl-C to stop.
 * With --every, it starts about 15 seconds later, and again after that many seconds. The servers do not stop in between.
 */
import { parseArgs } from "node:util";
import { serve } from "./serving.js";

const { values: args } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: { kind: { type: "string", default: "vibration-first" }, seed: { type: "string", default: "1" }, every: { type: "string" } },
});
const every = args.every === undefined ? undefined : Number(args.every);
const urls = await serve({ kind: args.kind, seed: Number(args.seed), every });
console.log(Object.entries(urls).map(([name, url]) => `${name.padEnd(12)} ${url}`).join("\n"));
console.log(`\nAsk your agent after about ${every ? 25 : 45} seconds: "Did the vibration of the press start before a light came on? What changed in the sound? Check the maintenance log and report an incident if its guide says so."`);
