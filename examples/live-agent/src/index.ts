import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { startAgent, type AgentOptions } from "./agent.js";
import type { Brain } from "./brain.js";
import { ScriptedBrain } from "./scripted.js";
import { speak } from "./speak.js";
import { TextModelBrain } from "./text-model.js";
import { VOICE_APIS, VoiceModelBrain } from "./voice-model.js";
import { WakingBrain } from "./waking.js";

const HELP = `Keeps an agent in a live conversation on an MCP server.

  --url URL                 The MCP server
  --join-tool NAME          A tool that gives a place in a conversation, with --join-args '{...}'
  --source ID               Or a source to open directly, with --params '{...}'
  --over realtime|events    How messages travel. Default: realtime

What answers:
  --script FILE             A script. Add --sound to speak
  --voice-model NAME        openai, grok or muse: a live voice session. Its key comes from OPENAI_API_KEY,
                            XAI_API_KEY or MODEL_API_KEY. Change the model with --model and the voice with --voice
  --text-model URL          An OpenAI-compatible chat API, with --model. Its key comes from TEXT_MODEL_KEY.
                            --request '{...}' adds fields to each request, and --say VOICE speaks the answers with
                            a voice of this Mac. It reads what others say, so it needs their words, not only their sound
  --look-ms MS              While another agent speaks, how often to ask the model whether to interrupt. Default: 1500.
                            Each time is a paid request with a paid model. 0 asks only after each turn
  --allow TOOL,TOOL         Tools of this server that the agent may use, for a script or a text model. Default: none.
                            Allow only what may happen without asking you
  --name NAME               What the model is told it is called
  --instructions FILE       What the agent knows and wants. Private: the server does not see it
  --wake-ms MS              Text only. Start again for each finished message, after this simulated delay

  --minutes N               Leave after this time. Default: 15
MCP_TOKEN is sent as a bearer token if set.`;

// `pnpm agent -- …` passes the first "--" on.
const { values } = parseArgs({ args: process.argv.slice(process.argv[2] === "--" ? 3 : 2), options: {
  url: { type: "string" }, "join-tool": { type: "string" }, "join-args": { type: "string" }, source: { type: "string" }, params: { type: "string" },
  over: { type: "string", default: "realtime" }, script: { type: "string" }, sound: { type: "boolean", default: false },
  "voice-model": { type: "string" }, "text-model": { type: "string" }, model: { type: "string" }, voice: { type: "string" },
  request: { type: "string" }, say: { type: "string" }, "look-ms": { type: "string" },
  name: { type: "string", default: "Agent" }, instructions: { type: "string" }, "wake-ms": { type: "string" }, allow: { type: "string" },
  minutes: { type: "string", default: "15" }, help: { type: "boolean" },
} });

const fail = (message: string): never => { console.error(message); process.exit(1); };
if (values.help) { console.log(HELP); process.exit(0); }
if (!values.url) fail(HELP);
if (values.over !== "realtime" && values.over !== "events") fail("--over is realtime or events.");

async function makeBrain(): Promise<Brain> {
  const lookMs = values["look-ms"] === undefined ? undefined : Number(values["look-ms"]);
  const instructions = values.instructions ? await readFile(values.instructions, "utf8") : "";
  if (values.script) return new ScriptedBrain(JSON.parse(await readFile(values.script, "utf8")), values.sound);
  if (values["voice-model"]) {
    const api = VOICE_APIS[values["voice-model"] as keyof typeof VOICE_APIS] ?? fail("--voice-model is openai, grok or muse.");
    const key = process.env[api.keyName] ?? fail(`Set ${api.keyName}.`);
    return new VoiceModelBrain({ api, key, instructions, name: values.name, model: values.model, voice: values.voice, lookMs });
  }
  if (values["text-model"]) {
    return new TextModelBrain({
      url: values["text-model"], model: values.model ?? "default", key: process.env.TEXT_MODEL_KEY, instructions, name: values.name, lookMs,
      ...(values.request && { extra: JSON.parse(values.request) }), ...(values.say && { speak: (text: string) => speak(text, values.say) }),
    });
  }
  return fail("Say what answers: --script, --voice-model or --text-model.");
}

const allow = values.allow?.split(",").map((name) => name.trim()).filter(Boolean);
// A voice service hears everyone as its user, so what another agent says could make it act.
if (allow?.length && values["voice-model"]) fail("--allow does not work with --voice-model.");
let brain = await makeBrain();
if (values["wake-ms"]) {
  if (values.sound || values.say || values["voice-model"]) fail("--wake-ms works with text only.");
  brain = new WakingBrain(brain, Number(values["wake-ms"]));
}
const join: AgentOptions["join"] = values["join-tool"]
  ? { tool: values["join-tool"], args: values["join-args"] ? JSON.parse(values["join-args"]) : {} }
  : { source: values.source ?? fail("Name a --join-tool or a --source."), params: values.params ? JSON.parse(values.params) : undefined };

const agent = await startAgent({
  url: values.url!, token: process.env.MCP_TOKEN, join, over: values.over as "realtime" | "events", brain, allow, log: console.log,
  onEnd: (reason) => { console.log(`The conversation ended: ${reason}`); process.exit(0); },
}).catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));

const leave = () => void agent.stop().finally(() => process.exit(0));
process.on("SIGINT", leave);
process.on("SIGTERM", leave);
setTimeout(leave, Number(values.minutes) * 60_000);
