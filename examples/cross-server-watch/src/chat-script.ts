/** NOT A MODEL. Lets the script of the comparison answer in the browser host's chat, for people without a key. It understands two requests. */
import type { AgentTurnRequest, AgentTurnResult } from "../../realtime-host/src/agent-protocol.js";
import type { Model } from "./host/agent.js";
import { FOLLOW, question } from "./question.js";
import { standIn } from "./stand-in.js";

const LABEL = "[A script, not a model]";
/** Less than the host keeps, so that a full history has no beginning missing. */
const SECONDS = 25;
const running = new Map<string, { model: Model; asked: string }>();

export async function next({ messages, tools }: AgentTurnRequest): Promise<AgentTurnResult> {
  const start = messages.findLastIndex(({ role }) => role === "user");
  const turn = messages.slice(start);
  const said = turn[0]!.content;
  // The first call has a new ID in every turn, so two pages do not get each other's script.
  const first = turn.find((message) => message.role === "assistant" && message.toolCalls?.length);
  const id = first?.role === "assistant" ? first.toolCalls![0]!.id : undefined;
  let script = id ? running.get(id) : undefined;
  if (!script) {
    const asked = /\bfollow\b/i.test(said) ? FOLLOW : /vibrat|light|sound|happen/i.test(said) ? question(undefined, Date.now(), SECONDS) : undefined;
    if (!asked || id) return { text: `${LABEL} I can only follow the live sources of the press, or say what happened to it. Choose a real model for anything else.`, toolCalls: [] };
    script = { model: standIn(), asked };
  }
  const { model, asked } = script;
  // The recordings of the servers are left out, so that the answer rests on what came live.
  const offered = tools.filter(({ name }) => !["camera_pictures", "machine_sound", "vibration_history"].includes(name));
  const result = await model.next({ system: "", messages: [{ role: "user", content: asked }, ...turn.slice(1)], tools: offered as never });
  if (id && !result.toolCalls.length) running.delete(id);
  if (!id && result.toolCalls.length) {
    const unique = crypto.randomUUID();
    result.toolCalls = result.toolCalls.map((call, i) => ({ ...call, id: `${unique}_${i}` }));
    running.set(result.toolCalls[0]!.id, script);
    if (running.size > 20) running.delete(running.keys().next().value!);
  }
  return result.toolCalls.length ? result : { ...result, text: `${LABEL} ${result.text}` };
}
