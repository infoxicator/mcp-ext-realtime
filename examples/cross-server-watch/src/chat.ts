/**
 * The same three servers in the browser host's ordinary chat. No server has an App.
 *
 *   pnpm cross-server:chat [-- --kind <kind>] [--seed <n>] [--every <seconds>]
 *
 * Open http://localhost:8290. The incident comes every 40 seconds. Without a key, the "Mock" model is a script (chat-script.ts).
 * With OPENAI_API_KEY, ANTHROPIC_API_KEY or GEMINI_API_KEY set, or a key typed in the page, choose that provider for a real model.
 */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { serve } from "./serving.js";

const { values: args } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: { kind: { type: "string", default: "vibration-first" }, seed: { type: "string", default: "1" }, every: { type: "string", default: "40" } },
});
const urls = await serve({ kind: args.kind, seed: Number(args.seed), every: Number(args.every) });
process.env.HOST_PORT ??= "8290";
process.env.SANDBOX_PORT ??= "8291";
process.env.SERVERS = JSON.stringify(Object.values(urls));
process.env.SCRIPTED_MODEL = fileURLToPath(new URL("chat-script.ts", import.meta.url));
await import("../../realtime-host/serve.js");
console.log(`\nOpen http://localhost:${process.env.HOST_PORT}\n  1. Say: Follow the live sources of the press.\n  2. Wait until a light comes on, and a few seconds more. It comes every ${args.every} seconds.\n  3. Ask: Did the vibration start before the light, what changed in the sound, and what should we report?`);
