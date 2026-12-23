import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEMO_AGENTS, type DemoSetup } from "./room-protocol.js";

/** The official live voice services, and where each finds its key. */
const MODELS = [
  { model: "openai", key: "OPENAI_API_KEY" }, { model: "grok", key: "XAI_API_KEY" }, { model: "muse", key: "MODEL_API_KEY" },
];
/** Only the agent that knows about deploys may change the simulated service. The voice models have no tools. */
const MAY_INSTALL = "Deploys";
export const voiceModelsReady = () => MODELS.every(({ key }) => Boolean(process.env[key]));

/** Any model with an OpenAI-compatible chat API, on this computer or elsewhere. Its key, if any, is in TEXT_MODEL_KEY. */
export interface TextModel {
  url: string;
  model: string;
  /** More fields for each request, as JSON. */
  request?: string;
}
export function textModelFromEnvironment(): TextModel | undefined {
  const { TEXT_MODEL_URL: url, TEXT_MODEL: model = "default", TEXT_MODEL_REQUEST: request } = process.env;
  return url ? { url, model, request } : undefined;
}
/** Voices that a Mac has from the start. */
const VOICES = ["Daniel", "Moira", "Karen"];

const root = import.meta.url.includes("/dist/") ? "../../" : "../";
const agentFile = (name: string) => fileURLToPath(new URL(`${root}agents/${name}`, import.meta.url));
const host = fileURLToPath(new URL(`${root}../live-agent/`, import.meta.url));

/**
 * Starts the demo's agents, each in its own process, with the generic agent host. The server only does this so that
 * one click shows the demo. Any other host can join the same way, with an invitation.
 */
export function startDemoAgents(options: {
  url: string; token?: string; setup: DemoSetup; textModel?: TextModel; wakeMs: number; invite: (name: string) => string; onError: (message: string) => void;
}): () => void {
  if (!existsSync(host)) throw new Error("The demo's agent host is not on this computer.");
  const { url, token, setup: { way, medium, brains }, textModel, wakeMs, invite, onError } = options;
  let stopping = false;
  const children: ChildProcess[] = DEMO_AGENTS.map((name, i) => {
    const file = name.toLowerCase();
    const args = [
      "--url", url, "--join-tool", "join_roundtable", "--join-args", JSON.stringify({ invitation: invite(name) }),
      "--over", way === "realtime" ? "realtime" : "events", ...(way === "wake" ? ["--wake-ms", String(wakeMs)] : []),
      ...(name === MAY_INSTALL && brains !== "voice-models" ? ["--allow", "install_payment_version"] : []),
      ...(brains === "scripts" ? ["--script", agentFile(`${file}.json`), ...(medium === "sound" ? ["--sound"] : [])]
        : ["--instructions", agentFile(`${file}.md`), "--name", name, ...(brains === "voice-models"
          ? ["--voice-model", MODELS[i]!.model]
          : ["--text-model", textModel!.url, "--model", textModel!.model, ...(textModel!.request ? ["--request", textModel!.request] : []),
            ...(medium === "sound" ? ["--say", VOICES[i]!] : [])])]),
    ];
    const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts", ...args], {
      cwd: host, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, ...(token && { MCP_TOKEN: token }) },
    });
    let errors = "";
    child.stderr!.on("data", (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-400); });
    child.on("error", (error) => onError(`${name}: ${error.message}`));
    child.on("exit", (code) => { if (!stopping && code) onError(`${name} stopped. ${errors.trim()}`); });
    return child;
  });
  return () => {
    stopping = true;
    for (const child of children) child.kill("SIGTERM");
  };
}
