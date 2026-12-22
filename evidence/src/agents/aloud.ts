// A person asks three agents a question aloud, through a WebRTC microphone, as from a browser. Everything runs as in the
// demo: the roundtable server, each agent as its own program, and speech recognition on this Mac.
//
//   tsx src/agents/aloud.ts                     the demo's scripts, in each way that words can travel
//   tsx src/agents/aloud.ts --answers stand-in  agents that interrupt each other and are interrupted aloud. Not a model
//   TEXT_MODEL_URL=… TEXT_MODEL=… tsx src/agents/aloud.ts --answers text-model
//   OPENAI_API_KEY=… XAI_API_KEY=… MODEL_API_KEY=… tsx src/agents/aloud.ts --answers voice-models
//                                               real models, with questions that no code here knows. Costs money
import { mkdir, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { parseArgs } from "node:util";
import { SOUND_FRAME_MS, SOUND_RATE, encodeSound, type ConversationState, type Cut, type Said, type ServerMessage } from "@mcp-realtime/conversation-profile";
import { connectSource, createRealtimeClientExtension, listSources } from "@mcp-realtime/ext-realtime/client";
import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { MediaStreamTrack, RTCPeerConnection, useOPUS } from "werift";
import { speak } from "../../../examples/live-agent/src/speak.js";
import { createRoundtableServer } from "../../../examples/roundtable-server/server.js";
import { textModelFromEnvironment } from "../../../examples/roundtable-server/src/demo-agents.js";
import { Speaker } from "../../../examples/roundtable-server/src/person-sound.js";
import type { DemoSetup, RoomView, Spoken } from "../../../examples/roundtable-server/src/room-protocol.js";
import { MacSpeechToText } from "../../../examples/roundtable-server/src/speech-to-text.js";
import { connect } from "../lib/mcp.js";
import { now, sleep } from "../lib/util.js";
import { standInModel } from "./stand-in-model.js";

const { values } = parseArgs({ options: {
  answers: { type: "string", default: "scripts" }, about: { type: "string", default: "" },
  question: { type: "string", default: "Card payments have been failing since two o'clock. How do we get them working again quickly?" },
  "follow-up": { type: "string", default: "Wait. Can people still pay with gift cards while we do that?" },
  seconds: { type: "string", default: "75" }, save: { type: "boolean", default: false },
} });
const print = console.log;
console.log = (...args: unknown[]) => { if (!/^\[(roundtable|aloud)/.test(String(args[0]))) print(...args); };

const until = async <T>(check: () => T, what: string, ms = 30_000): Promise<NonNullable<T>> => {
  for (const start = now(); ; await sleep(5)) {
    const value = check();
    if (value) return value;
    if (now() - start > ms) throw new Error(`Timed out: ${what}`);
  }
};
interface Turn { key: string; who: string; agent: boolean; startedAt: number; text: string; endedAt?: number; stopped?: string; soundMs?: number; heardAt?: number }

const speechToText = await new MacSpeechToText().prepare();
if (!speechToText.ready) throw new Error(`Speech recognition: ${speechToText.problem}`);
const standIn = values.answers === "stand-in";
const textModel = standIn ? { url: await standInModel(), model: "stand-in" } : textModelFromEnvironment();

/** The server, the person at a microphone, and all that the person sees and hears. */
async function openRoom() {
  let url = "";
  const roundtable = createRoundtableServer({ url: () => url, token: () => undefined, speechToText, textModel });
  const server = await startRealtimeMcpServer({ name: "aloud", port: 0, host: "127.0.0.1", registry: roundtable.registry, createMcpServer: roundtable.createServer });
  url = `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}/mcp`;
  const client = await connect(url, [createRealtimeClientExtension()]);
  const microphone = new MediaStreamTrack({ kind: "audio" });
  const loud: number[] = [];
  const call = await connectSource(client, (await listSources(client))[0]!, {
    profile: "webrtc", tracks: [microphone as never],
    createPeer: () => {
      const peer = new RTCPeerConnection({ bundlePolicy: "max-bundle", codecs: { audio: [useOPUS()] } });
      // Opus needs only a few bytes for silence.
      peer.onTrack.subscribe((track) => track.onReceiveRtp.subscribe(({ payload }) => { if (payload.length > 20) loud.push(now()); }));
      return peer as never;
    },
  });
  const turns = new Map<string, Turn>();
  let state: ConversationState | undefined;
  let view: RoomView | undefined;
  call.onApp((payload) => {
    const message = payload as ServerMessage | RoomView | Spoken;
    if (message.type === "roundtable:view") { view = message; return; }
    if (message.type === "roundtable:spoke") {
      const key = `you/${message.turn}`;
      const mine = turns.get(key) ?? { key, who: "Person", agent: false, startedAt: now(), text: "" };
      turns.set(key, message.words === undefined ? mine : { ...mine, text: message.words, endedAt: now() });
      return;
    }
    if (message.type === "conversation/state") { state = message; return; }
    const heard = message as Said | Cut;
    const key = `${heard.from}/${heard.turn}`;
    const by = (id?: number) => state?.participants.find((participant) => participant.id === id);
    let turn = turns.get(key);
    if (!turn) turns.set(key, turn = { key, who: by(heard.from)?.name ?? "?", agent: by(heard.from)?.kind === "agent", startedAt: now(), text: "" });
    if (heard.type === "conversation/said") { turn.text += heard.delta; if (heard.done) turn.endedAt = now(); }
    else Object.assign(turn, { text: turn.text.slice(0, heard.at), endedAt: now(), soundMs: heard.soundMs, stopped: heard.reason + (heard.by ? ` by ${by(heard.by)?.name}` : "") });
  });
  call.sendApp({ type: "conversation/join", since: 0 });
  const voice = new Speaker((packet) => microphone.writeRtp(packet));
  await until(() => state && view, "the conversation");
  let spoken = 0;
  return {
    turns, loud, get state() { return state!; }, get view() { return view!; }, call,
    async start(setup: DemoSetup) {
      call.sendApp({ type: "roundtable:start", setup });
      await until(() => { if (view?.running?.error) throw new Error(view.running.error); return view?.running?.ready === 3 && state!.participants.length === 4; }, "the agents", 60_000);
      await sleep(1_500);
    },
    /** Resolves when the last sound has left. */
    async say(pcm: Int16Array) {
      const frame = SOUND_RATE * SOUND_FRAME_MS / 1_000;
      const last = pcm.findLastIndex((sample) => Math.abs(sample) > 300);
      const words = pcm.slice(0, last);
      spoken += 1;
      for (let at = 0; at < words.length; at += frame) {
        const part = new Int16Array(frame);
        part.set(words.subarray(at, at + frame));
        voice.hear(encodeSound({ from: 9, turn: spoken, pcm: part }));
      }
      await sleep(words.length * 1_000 / SOUND_RATE + 2 * SOUND_FRAME_MS);
      return now();
    },
    async close() { voice.close(); roundtable.close(); await call.close(); await client.close(); await server.close(); },
  };
}
const quietFor = (room: Awaited<ReturnType<typeof openRoom>>, ms: number) => {
  const last = [...room.turns.values()].at(-1);
  return room.state.speaking.length === 0 && last?.endedAt !== undefined && now() - last.endedAt > ms;
};
const seconds = (ms?: number) => ms === undefined ? "–" : `${(ms / 1_000).toFixed(1)} s`;
const pcmOf = async (text: string) => speak(text, "Samantha");
const lines: string[] = [];

if (values.answers === "scripts") {
  const question = await pcmOf("Checkout is slow. Please find the cause together.");
  const ways = [
    ["Events wake an agent, text", { way: "wake", medium: "text" }], ["Tools and Events, stays live, text", { way: "events", medium: "text" }],
    ["Realtime, text", { way: "realtime", medium: "text" }], ["Tools and Events, stays live, voice", { way: "events", medium: "sound" }], ["Realtime, voice", { way: "realtime", medium: "sound" }],
  ] as const;
  // The slow one waits most of the time, so it does not disturb the others.
  const measure = async ([label, setup]: typeof ways[number]) => {
    const room = await openRoom();
    await room.start({ ...setup, brains: "scripts" });
    const askedAt = await room.say(question);
    await until(() => [...room.turns.values()].some(({ who, endedAt }) => who === "Deploys" && endedAt && room.turns.size >= 5), "the script", 130_000);
    await until(() => quietFor(room, setup.way === "wake" ? 17_000 : 1_500), "the end", 60_000);
    const agents = [...room.turns.values()].filter(({ agent }) => agent);
    const first = setup.medium === "sound" ? room.loud.find((at) => at > agents[0]!.startedAt - 100)! : agents[0]!.startedAt;
    const result = {
      label, ...setup, question: [...room.turns.values()].find(({ agent }) => !agent)!.text,
      firstReplyMs: Math.round(first - askedAt), completeMs: Math.round(agents.at(-1)!.endedAt! - askedAt),
      simulatedMs: room.view.runs[0]!.simulatedMs ?? 0, turns: agents.length, interruptions: agents.filter(({ stopped }) => stopped).length,
    };
    await room.close();
    return result;
  };
  const [wake, ...others] = ways;
  const slow = measure(wake);
  const results = [];
  for (const way of others) results.push(await measure(way));
  const all = [await slow, ...results];
  lines.push(
    "**The demo's scripts, asked aloud.** From the last sound of the question. Scripts speak, not models. One run each.", "",
    "| Way | First reply | Last answer over | Of that, simulated start of agents | Turns | Interruptions |", "| --- | --- | --- | --- | --- | --- |",
    ...all.map((run) => `| ${run.label} | ${seconds(run.firstReplyMs)} | ${seconds(run.completeMs)} | ${run.simulatedMs ? seconds(run.simulatedMs) : "none"} | ${run.turns} | ${run.interruptions} |`), "",
    `The question arrived as: “${all[0]!.question}”`, "",
  );
  await save("agents-aloud", all);
} else {
  if (!standIn && values.answers !== "text-model" && values.answers !== "voice-models") throw new Error("--answers is scripts, stand-in, text-model or voice-models.");
  const brains = values.answers === "voice-models" ? "voice-models" : "text-model";
  const who = standIn ? "fixed answers in the place of a model" : brains === "voice-models" ? "the voice models of OpenAI, xAI and Meta" : textModel?.model;
  const [question, followUp] = await Promise.all([pcmOf(values.question), pcmOf(values["follow-up"])]);
  const room = await openRoom();
  await room.start({ way: "realtime", medium: "sound", brains });
  const startedAt = now();
  const askedAt = await room.say(question);
  const agents = () => [...room.turns.values()].filter(({ agent }) => agent);
  // The person speaks while an agent does, once at least two have taken part.
  const deadline = now() + Number(values.seconds) * 1_000;
  const candidate = () => agents().length >= 3 && agents().find(({ endedAt, startedAt }) => endedAt === undefined && now() - startedAt > 1_500);
  await until(() => candidate() || quietFor(room, 12_000) || now() > deadline, "someone who speaks", 200_000);
  const interruptedAt = now();
  const overlapped = room.state.speaking.length > 0;
  const followedUpAt = await room.say(followUp);
  await until(() => quietFor(room, 12_000) || room.state.paused === "limit" || now() > deadline + 30_000, "the end", 200_000);
  room.call.sendApp({ type: "conversation/pause", paused: true });
  await sleep(300);
  const all = [...room.turns.values()];
  const firstAfter = (at: number) => agents().find(({ startedAt }) => startedAt > at);
  const report = {
    askedAloud: values.question, followUpAloud: values["follow-up"], model: who, about: values.about,
    firstReplyMs: Math.round(room.loud.find((at) => at > (firstAfter(askedAt)?.startedAt ?? Infinity) - 100)! - askedAt),
    interruptedAnAgent: overlapped, followUpStoppedAfterMs: overlapped ? Math.round(all.find(({ stopped, agent, endedAt }) => agent && endedAt! > interruptedAt && /ada|You|by/.test(stopped ?? ""))!.endedAt! - interruptedAt) : undefined,
    followUpReplyMs: firstAfter(followedUpAt) && Math.round(room.loud.find((at) => at > firstAfter(followedUpAt)!.startedAt - 100)! - followedUpAt),
    corrections: agents().filter(({ stopped }) => /by (Logs|Deploys|Support)/.test(stopped ?? "")).length,
    turns: all.map(({ who, agent, startedAt: at, endedAt, text, stopped }) => ({ who, agent, atMs: Math.round(at - startedAt), endMs: endedAt && Math.round(endedAt - startedAt), text: text.trim(), stopped })),
  };
  lines.push(
    `**Asked and interrupted aloud, with ${who}.** ${standIn ? "Speech, recognition, hosts and server are real. The answers are not." : values.about}`, "",
    `First sound of an answer ${seconds(report.firstReplyMs)} after the question. ${report.corrections} time(s) an agent stopped another before it had finished. ${overlapped
      ? `The person's voice stopped the agent after ${seconds(report.followUpStoppedAfterMs)}, and was answered ${seconds(report.followUpReplyMs)} after its end.` : `The follow-up was answered after ${seconds(report.followUpReplyMs)}.`}`, "",
    "| At | Who | What the others heard | |", "| --- | --- | --- | --- |",
    ...report.turns.map(({ who, agent, atMs, text, stopped }) => `| ${seconds(atMs)} | ${agent ? who : "**Person**, aloud"} | ${text.replaceAll("|", "\\|") || "(nothing)"} | ${stopped ?? ""} |`), "",
  );
  await room.close();
  await save(standIn ? "agents-aloud-stand-in" : "agents-aloud-models", report);
}

async function save(name: string, report: unknown) {
  print(lines.join("\n"));
  if (!values.save) return;
  const folder = new URL("../../results/", import.meta.url);
  await mkdir(folder, { recursive: true });
  await writeFile(new URL(`${name}.json`, folder), `${JSON.stringify({ date: new Date().toISOString().slice(0, 10), node: process.version, report }, null, 2)}\n`);
  await writeFile(new URL(`${name}.md`, folder), `Run on ${new Date().toISOString().slice(0, 10)} with ${process.version}.\n\n${lines.join("\n")}`);
}
process.exit(0);
