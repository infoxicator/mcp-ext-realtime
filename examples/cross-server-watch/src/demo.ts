/**
 * A model in a host with no UI follows three independent MCP servers, and then answers a question that needs all of them.
 *
 *   pnpm cross-server                       about 20 seconds, no key, no browser
 *   --kind <kind> --condition <condition> --seed <n>    another incident; see world.ts for the names
 *   --ask                                   be asked before a source is followed or an incident is reported
 *   --refuse <source>, --stop <source>      refuse a source, or stop it half way: press-camera, press-microphone, press-vibration
 *   --provider openai|anthropic|gemini      a real model instead of the script. Needs that provider's key, costs money, and sends it the data
 *   --model <name>                          which model of that provider
 *   --full                                  print everything the model receives
 *
 * What the model received is saved in out/, with the pictures, as JSON and as a page.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import readline from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { AgentProvider } from "../../realtime-host/src/agent-protocol.js";
import { providerModel, runAgent, type Model, type ModelTurn, type Outcome } from "./host/agent.js";
import { Host, type ToolAnswer } from "./host/host.js";
import { Lab } from "./lab.js";
import { FOLLOW, question } from "./question.js";
import { asPage } from "./replay.js";
import { reportedBy } from "./run.js";
import { standIn } from "./stand-in.js";
import { CONDITIONS, HOST_KEEPS_MS, KINDS, LENGTH_MS, makeScenario, type Condition, type Kind } from "./world.js";

const { values: args } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    kind: { type: "string", default: "vibration-first" }, condition: { type: "string", default: "clean" }, seed: { type: "string", default: "1" },
    ask: { type: "boolean", default: false }, refuse: { type: "string", multiple: true, default: [] }, stop: { type: "string", multiple: true, default: [] },
    provider: { type: "string" }, model: { type: "string" }, full: { type: "boolean", default: false },
  },
});
if (!KINDS.includes(args.kind as Kind)) throw new Error(`--kind is one of: ${KINDS.join(", ")}.`);
if (!CONDITIONS.includes(args.condition as Condition)) throw new Error(`--condition is one of: ${CONDITIONS.join(", ")}.`);
if (args.condition === "network-lost") throw new Error("The demo has no switch for its network. Use pnpm cross-server:compare --condition network-lost.");

const terminal = args.ask ? readline.createInterface({ input: process.stdin, output: process.stdout }) : undefined;
// The model can follow several sources at once, but the terminal drops a question that is asked while another is open.
let lastQuestion: Promise<unknown> = Promise.resolve();
const agree = async (what: string) => {
  if (!terminal) { console.log(`  consent: ${what} yes (use --ask to decide yourself)`); return true; }
  const answer = lastQuestion.then(() => terminal.question(`  ${what} [y/N] `));
  lastQuestion = answer;
  return /^y/i.test(await answer);
};

const model: Model = args.provider ? await providerModel(args.provider as AgentProvider, args.model) : standIn();
const scenario = makeScenario(args.kind as Kind, args.condition as Condition, Number(args.seed));
const refused = [...args.refuse, ...(scenario.refuseCamera ? ["press-camera"] : [])];
console.log(`Model: ${model.label}`);

const lab = await Lab.start();
let host: Host | undefined;
let failed = false;
try {
  const ports = await lab.prepare(scenario);
  console.log(`Three MCP servers in three processes: ${Object.entries(ports).map(([name, port]) => `${name} :${port}`).join(", ")}`);
  host = new Host({
    keepMs: HOST_KEEPS_MS, log: (line) => console.log(`  host: ${line}`),
    consent: (asked) => {
      const name = [...host!.sources()].find(([, { source }]) => asked.includes(`"${source.title}"`))?.[0];
      if (!name || !refused.includes(name)) return agree(asked);
      console.log(`  consent: ${asked} no`);
      return false;
    },
    approve: (tool, input) => agree(`Allow "${tool}" with ${JSON.stringify(input)}?`),
  });
  for (const name of ["camera", "telemetry", "maintenance"] as const) await host.connect(`http://127.0.0.1:${ports[name]}/mcp`, name === "maintenance" ? "demo" : undefined);

  const show = (turn: ModelTurn, answers: ToolAnswer[]) => turn.toolCalls.forEach((call, i) => {
    const { text, images, isError } = answers[i]!;
    console.log(`  model → ${call.name} ${JSON.stringify(call.arguments)}`);
    console.log(`  model ← ${isError ? "failed: " : ""}${args.full || text.length < 220 ? text : `${text.slice(0, 220)}… (${text.length} characters)`}${images.length ? ` + ${images.length} pictures` : ""}`);
  });
  // The recordings of the servers are left out, so that the answer rests on what came live.
  const tools = () => host!.tools({ only: (server) => server === "press-maintenance" });

  console.log(`\nUser: ${FOLLOW}`);
  const following = await runAgent({ model, tools: tools(), user: FOLLOW, onTurn: show });
  console.log(`Model: ${following.answer}`);

  const startAt = Date.now() + 200;
  lab.begin(startAt);
  console.log(`\nThe machine runs for ${LENGTH_MS / 1000} seconds. The host listens, and the model does nothing.`);
  await sleep(LENGTH_MS / 2);
  for (const name of args.stop) await host.stop(name);
  await sleep(startAt + LENGTH_MS - Date.now());

  const asked = question();
  console.log(`\nUser: ${asked}`);
  const outcome: Outcome = await runAgent({ model: args.provider ? model : standIn(), tools: tools(), user: asked, onTurn: show });
  const reported = await reportedBy(host);
  console.log(`\nModel: ${outcome.answer}`);
  console.log(`\nIn the maintenance server: ${reported === "none" ? "no incident" : `an incident "${reported}", reported by "demo"`}`);
  const { truth, expected } = scenario;
  const at = (ms: number | undefined) => ms === undefined ? "never" : `${(ms / 1000).toFixed(2)} s`;
  console.log(`What really happened (only the scorer knows): vibration ${at(truth.vibrationAt)}, light ${at(truth.lightAt)}, sound ${truth.sound} ${at(truth.soundAt)}.`);
  const limited = args.refuse.length || args.stop.length ? " You took a source away, so another answer can be right." : "";
  console.log(`Right answer: ${expected.order}, ${expected.sound}, report ${expected.flag}.${limited}`);
  console.log(`The model received ${outcome.cost.textChars} characters and ${outcome.cost.images} pictures in ${outcome.cost.turns} turns.`);

  const folder = fileURLToPath(new URL(`../out/${args.kind}-${args.condition}-${args.seed}/`, import.meta.url));
  mkdirSync(folder, { recursive: true });
  writeFileSync(`${folder}conversation.json`, JSON.stringify({ model: model.label, scenario: scenario.id, messages: outcome.messages }, null, 2));
  writeFileSync(`${folder}conversation.html`, asPage(model.label, scenario.id, outcome.messages));
  console.log(`Everything it received: ${folder}conversation.html and conversation.json`);
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  terminal?.close();
  await host?.close();
  lab.close();
}
process.exit(failed ? 1 : 0);
