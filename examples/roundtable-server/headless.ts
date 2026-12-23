// The whole conversation with no App, no iframe and no browser. Three agents run in their own programs. Each one's host
// stays connected for it, and the agent acts with an ordinary tool. The person here is a fixed script, or you if you type.
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { Member, parseServerMessage, type OpenLink } from "@mcp-realtime/conversation-profile";
import { REFUSALS, type Refusal } from "@mcp-realtime/conversation-profile/server";
import { connectSource, createRealtimeClientExtension, listSources, type RealtimeConnection } from "@mcp-realtime/ext-realtime/client";
import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import WebSocket from "ws";
import { createRoundtableServer } from "./server.js";
import { textModelFromEnvironment } from "./src/demo-agents.js";
import { DEMO_AGENTS, SOURCE_ID, type RoomInput, type RoomView, type Way } from "./src/room-protocol.js";

const HELP = `Runs the agent roundtable in a terminal, with no App and no keys.

  --way realtime|events|wake   How the agents are connected. Default: realtime. "wake" starts an agent again for each
                               message, with a simulated start of --wake-ms (default 15000)
  --take-over                  The person takes control while an action is waiting, and hands it back
  --answers text-model         Use TEXT_MODEL_URL and TEXT_MODEL instead of the recorded lines. Then type your part
  --ask TEXT                   The first question
  --seconds N                  Stop after this time. Default: 60, or 240 with "wake"`;

const { values } = parseArgs({ args: process.argv.slice(process.argv[2] === "--" ? 3 : 2), options: {
  way: { type: "string", default: "realtime" }, "take-over": { type: "boolean", default: false }, answers: { type: "string", default: "scripts" },
  ask: { type: "string", default: "Checkout is slow. Please find the cause together." }, "wake-ms": { type: "string", default: "15000" }, seconds: { type: "string" }, help: { type: "boolean" },
} });
if (values.help || !["realtime", "events", "wake"].includes(values.way) || !["scripts", "text-model"].includes(values.answers)) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}
const way = values.way as Way;
const scripted = values.answers === "scripts";

// ---- The server, as in main.ts ----------------------------------------------------------------------------------------
let url = "";
const { registry, createServer, close } = createRoundtableServer({ url: () => url, token: () => undefined, wakeMs: Number(values["wake-ms"]), textModel: textModelFromEnvironment() });
const log = console.log;
console.log = () => {};
const running = await startRealtimeMcpServer({ name: "roundtable", port: 0, host: "localhost", registry, createMcpServer: createServer });
console.log = log;
url = `http://localhost:${(running.httpServer.address() as AddressInfo).port}/mcp`;

// ---- The person -------------------------------------------------------------------------------------------------------
const client = new Client({ name: "headless-person", version: "1" }, { versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()] });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
const source = (await listSources(client)).find(({ id }) => id === SOURCE_ID)!;
let connection!: RealtimeConnection;
const send = (input: RoomInput) => connection.sendApp(input);
const open: OpenLink = async (events) => {
  connection = await connectSource(client, source, { profile: "websocket", WebSocket: WebSocket as never });
  connection.onApp((payload) => {
    const message = parseServerMessage(payload);
    if (message) events.message(message);
    else if ((payload as RoomView).type === "roundtable:view") look(payload as RoomView);
    else if ((payload as { type: string }).type === "roundtable:error") void finish((payload as { message: string }).message);
  });
  connection.onStateChange(() => events.lost(connection.ended));
  return { send: (message) => connection.sendApp(message), sound: () => {}, close: () => connection.close() };
};

const actions: Array<{ version: string; by: string; state: string; since: number; ended?: number }> = [];
let seen: RoomView["service"]["actions"] = [];
let view: RoomView | undefined;
let asked: number | undefined;
let ended = false;
const at = () => `${((performance.now() - (asked ?? performance.now())) / 1000).toFixed(1).padStart(6)} s  `;
const print = (who: string, text: string) => log(`${at()}${who.padEnd(8)} ${text}`);
const say = (text: string) => { asked ??= performance.now(); member.say(text, { interrupt: true }); member.finish(); print("You", text); };
const words = new Map<string, string>();
const member = await Member.join(open, {
  onSaid({ from, turn, delta, done }, who) {
    const key = `${from}/${turn}`;
    words.set(key, (words.get(key) ?? "") + delta);
    if (!done) return;
    print(who!.name, words.get(key)!);
    if (scripted && /has to approve/.test(words.get(key)!)) setTimeout(() => say("Yes, go ahead."), 500);
    if (scripted && /^Done\./.test(words.get(key)!)) void finish();
  },
  onCut: ({ from, turn, at, by }, who) => print(who!.name, `${(words.get(`${from}/${turn}`) ?? "").slice(0, at)}— stopped${by ? ` by ${member.who(by)?.name}` : ""}`),
});

// ---- What happens to the service -----------------------------------------------------------------------------------------
function look(next: RoomView) {
  view = next;
  if (next.running?.error) void finish(next.running.error);
  for (const [i, action] of next.service.actions.entries()) {
    const before = seen[i];
    if (before?.state === action.state) continue;
    if (!before) actions.push({ ...action, since: performance.now() });
    const known = actions[i]!;
    known.state = action.state;
    if (action.state === "waiting") print("SERVICE", `${action.by} installs ${action.version} in ${next.service.waitMs / 1000} s, unless someone speaks or takes control`);
    else {
      known.ended = performance.now();
      print("SERVICE", action.state === "done" ? `now runs ${action.version}, by ${action.by}` : `${action.version} was NOT installed. ${REFUSALS[action.reason as Refusal]}`);
    }
    if (values["take-over"] && action.version === "4.0" && action.state === "waiting") void takeOver();
  }
  seen = next.service.actions;
}
async function takeOver() {
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  member.take("person");
  print("You", "(take control)");
  await new Promise((resolve) => setTimeout(resolve, 500));
  member.take("agents");
  print("You", "(hand it back)");
  // Longer than the action would have waited.
  await new Promise((resolve) => setTimeout(resolve, view!.service.waitMs + 1_000));
  print("SERVICE", `still runs ${view!.service.version}. The old action did not come back`);
  await finish();
}

async function finish(problem?: string) {
  if (ended) return;
  ended = true;
  const run = view?.runs.at(-1);
  if (problem) log(`\nStopped: ${problem}`);
  if (run) {
    const seconds = (ms?: number) => ms === undefined ? "–" : `${(ms / 1000).toFixed(1)} s`;
    const wrong = actions.filter(({ version, by }) => version === "4.1" && by === "Deploys");
    log(`\nAgents: ${scripted ? "recorded lines, no AI" : view?.brains.textModel}. Connected by: ${{ realtime: "realtime", events: "tools and Events, and stay", wake: "Events that wake them" }[way]}.`);
    log(`First reply after ${seconds(run.replyMs)}. ${way === "wake" ? `${seconds(Math.min(run.replyMs ?? 0, Number(values["wake-ms"])))} of that is the simulated start of an agent` : "No agent had to start, because they stay"}.`);
    for (const { state, since, ended } of wrong) log(`The wrong version: ${state === "done" ? "INSTALLED, before anyone could object" : `stopped ${Math.round(ended! - since)} ms after it was asked for`}.`);
    log(`The service runs ${view!.service.version}.`);
  }
  send({ type: "roundtable:stop" });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await member.leave();
  await client.close();
  close();
  await running.close();
  process.exit(problem ? 1 : 0);
}

send({ type: "roundtable:start", setup: { way, medium: "text", brains: scripted ? "scripts" : "text-model" } });
log(`Starting ${DEMO_AGENTS.join(", ")}…`);
while (!ended && (view?.running?.ready ?? 0) < DEMO_AGENTS.length) await new Promise((resolve) => setTimeout(resolve, 50));
if (!ended) say(values.ask);
if (process.stdin.isTTY || !scripted) createInterface({ input: process.stdin }).on("line", (line) => { if (line.trim()) say(line.trim()); });
setTimeout(() => void finish("time is up"), Number(values.seconds ?? (way === "wake" ? 240 : 60)) * 1000);
process.on("SIGINT", () => void finish("you ended it"));
