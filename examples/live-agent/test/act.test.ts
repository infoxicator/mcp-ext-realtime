import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Conversation } from "@mcp-realtime/conversation-profile/server";
import type { Seat } from "../src/brain.js";
import { ScriptedBrain } from "../src/scripted.js";
import { TextModelBrain } from "../src/text-model.js";
import { talk, until } from "./harness.js";

interface Request { messages: Array<{ role: string; content: string | null; tool_calls?: unknown[] }>; tools?: Array<{ function: { name: string } }> }
interface Answer { text?: string; version?: string; afterMs?: number }

/** A chat API that streams what the test decides. It stands in for a model, and says nothing about one. */
async function chat(t: TestContext, answer: (request: Request, n: number) => Answer | undefined) {
  const requests: Request[] = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body) as Request;
    requests.push(request);
    const { text = "", version, afterMs = 0 } = answer(request, requests.length) ?? { text: "PASS" };
    await delay(afterMs);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (delta: unknown) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
    for (const word of text.match(/\S+\s*/g) ?? []) { send({ content: word }); await delay(10); }
    // Arguments come in pieces, as from real services.
    if (version) {
      send({ tool_calls: [{ index: 0, id: "c1", function: { name: "install", arguments: "" } }] });
      for (const part of JSON.stringify({ version }).match(/.{1,5}/g)!) send({ tool_calls: [{ index: 0, function: { arguments: part } }] });
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { requests, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

/** One tool, which happens after 300 ms if nobody objects. */
const tools = (conversation: Conversation, done: string[]) => (id: number): Pick<Seat, "tools" | "call"> => ({
  tools: [{ name: "install", description: "Install a version", inputSchema: { type: "object", properties: { version: { type: "string" } } } }],
  async call(_tool, { version }, basis, signal) {
    const attempt = await conversation.attempt(id, basis, { waitMs: 300, signal, commit: () => done.push(String(version)) });
    return { ok: attempt.done, text: attempt.done ? "Done." : `Not done: ${attempt.reason}`, data: { ...attempt } };
  },
});

test("a text model announces and acts, hears why it was stopped, and does something else", async (t) => {
  const { agent, speaker, ask, said, conversation, textOf } = await talk(t);
  const done: string[] = [];
  const { requests, url } = await chat(t, ({ messages }) => {
    const last = messages.at(-1)!.content ?? "";
    if (/go ahead/.test(last)) return { text: "I install 4.1.", version: "4.1" };
    if (/Take 4\.0/.test(last)) return { text: "Then 4.0.", version: "4.0" };
    if (last === "Done.") return { text: "It runs." };
    return undefined;
  });
  const { id } = await agent("Deploys", new TextModelBrain({ url, model: "m", instructions: "", name: "Deploys", lookMs: 50 }), tools(conversation, done));
  const support = await speaker("Support");
  ask("Please go ahead.");
  await until(() => said.some((message) => message.from === id && message.type === "conversation/said" && message.done), "the announcement");
  await delay(100);
  for (const words of ["Wait. ", "4.1 has ", "the same ", "fault. "]) { support.member.say(words); await delay(80); }
  support.member.say("Take 4.0.");
  support.member.finish();
  await until(() => textOf(id, 3) === "It runs.", () => `the end, got ${JSON.stringify(requests.map(({ messages }) => messages.at(-1)))}`);
  assert.deepEqual(done, ["4.0"]);
  const history = requests.at(-1)!.messages;
  assert.ok(history.some(({ role, content }) => role === "tool" && content === "Not done: unheard"), "It is told that the first one did not happen");
  for (const [i, message] of history.entries()) if (message.tool_calls) assert.equal(history[i + 1]!.role, "tool", "Each call has its result");
  const early = requests.filter(({ messages }) => /still speaking/.test(messages.at(-1)!.content ?? ""));
  assert.ok(early.length && early.every(({ tools }) => !tools), "It gets no tools while it reacts to half a sentence");
});

test("what a model decided before a person stepped in does not happen, however late it answers", async (t) => {
  const { agent, ask, person, conversation } = await talk(t);
  const done: string[] = [];
  const { requests, url } = await chat(t, (_request, n) => n === 1 ? { version: "4.1", afterMs: 400 } : undefined);
  await agent("Deploys", new TextModelBrain({ url, model: "m", instructions: "", name: "Deploys" }), tools(conversation, done));
  ask("Please go ahead.");
  await until(() => requests.length === 1, "the question to the model");
  // Both while the model thinks. Nobody says anything, so only the control number shows it.
  person.take("person");
  person.take("agents");
  await until(() => requests.length === 2, "the model to hear the result");
  assert.equal(requests[1]!.messages.at(-1)!.content, "Not done: outdated");
  assert.deepEqual(done, []);
});

test("a script acts again after a remark, and not after a correction it was waiting for", async (t) => {
  for (const [remark, expected] of [["Good idea.", ["4.1"]], ["Not 4.1, please.", []]] as const) {
    const { agent, speaker, ask, said, conversation } = await talk(t);
    const done: string[] = [];
    const { id } = await agent("Deploys", new ScriptedBrain({ msPerWord: 5, thinkMs: 20, lines: [
      { when: "go ahead", say: "I install 4.1.", call: { tool: "install", arguments: { version: "4.1" } } }, { when: "not 4", takeBack: true },
    ] }, false), tools(conversation, done));
    const other = await speaker("Support");
    ask("Please go ahead.");
    await until(() => said.some((message) => message.from === id && message.type === "conversation/said" && message.done), "the announcement");
    await delay(100);
    other.member.say(remark);
    other.member.finish();
    await delay(600);
    assert.deepEqual(done, expected);
  }
});
