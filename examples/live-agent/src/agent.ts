import {
  Member, byEventsReference, isConversation, overEvents, overRealtime, type MemberEvents, type OpenLink,
} from "@mcp-realtime/conversation-profile";
import { createRealtimeClientExtension, getRealtimeReference, listSources } from "@mcp-realtime/ext-realtime/client";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import WebSocket from "ws";
import type { Brain } from "./brain.js";

export interface AgentOptions {
  url: string;
  token?: string;
  /** A tool that gives a place in a conversation, and its arguments. Or a source to open directly. */
  join: { tool: string; args?: Record<string, unknown> } | { source: string; params?: Record<string, unknown> };
  over: "realtime" | "events";
  brain: Brain;
  log?: (line: string) => void;
  onEnd?: (reason: string) => void;
}

/** Puts an agent in a conversation. It knows the agreement for conversations, and nothing about the server. */
export async function startAgent(options: AgentOptions) {
  try {
    await options.brain.prepare?.();
    return await join(options);
  } catch (error) {
    // A session with a model may be open, and cost money.
    options.brain.stop();
    throw error;
  }
}

async function join(options: AgentOptions) {
  const { url, token, join: where, over, brain, log = () => {} } = options;
  const events = new EventsClientExtension();
  const client = new Client({ name: "live-agent", version: "0.1.0" }, {
    versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension(), events],
  });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : {}));

  const open = await findConversation();
  async function findConversation(): Promise<OpenLink> {
    let reference = "source" in where ? { sourceId: where.source, params: where.params } : undefined;
    if ("tool" in where) {
      const result = await client.callTool({ name: where.tool, arguments: where.args ?? {} });
      if (result.isError) throw new Error(`${where.tool}: ${JSON.stringify(result.content)}`);
      if (over === "events") {
        const byEvents = byEventsReference(result);
        if (!byEvents) throw new Error(`${where.tool} does not say how to take part with tools and Events.`);
        return overEvents(client, events, byEvents);
      }
      reference = getRealtimeReference(result) as typeof reference;
    }
    if (over === "events") throw new Error("With tools and Events, name a tool that gives a place in the conversation.");
    const source = (await listSources(client)).find(({ id }) => id === reference?.sourceId);
    if (!source || !isConversation(source)) throw new Error("The server offers no conversation there that this host can take part in.");
    return overRealtime(client, source, reference!.params, WebSocket);
  }

  const texts = new Map<string, string>();
  let mine = "";
  let member!: Member;
  let ready = false;
  const early: Array<() => void> = [];
  /** Until the brain has started, keep what happens for it. */
  const pass = (work: () => void) => { if (ready) work(); else early.push(work); };
  const listeners: MemberEvents = {
    onSaid(said, who) {
      const key = `${said.from}/${said.turn}`;
      texts.set(key, (texts.get(key) ?? "") + said.delta);
      if (said.done) { log(`${who?.name}: ${texts.get(key)}`); texts.delete(key); }
      pass(() => brain.onSaid?.(said, who));
    },
    onCut(cut, who) {
      const key = `${cut.from}/${cut.turn}`;
      log(`${who?.name}: ${(texts.get(key) ?? "").slice(0, cut.at)}— (${cut.reason})`);
      texts.delete(key);
      pass(() => brain.onCut?.(cut, who));
    },
    onStopped(cut, unsent) {
      log(`(I was stopped: ${cut.reason})`);
      mine = "";
      pass(() => brain.onStopped?.(cut, unsent));
    },
    onState: (state) => pass(() => brain.onState?.(state)),
    onSound: (frame) => { if (ready) brain.onSound?.(frame); },
    onEnd(reason) {
      brain.stop();
      void client.close();
      options.onEnd?.(reason);
    },
  };
  member = await Member.join(open, listeners);
  const seat = {
    say(...[delta, how]: Parameters<Member["say"]>) { mine += delta; member.say(delta, how); },
    sound: (pcm: Int16Array) => member.sound(pcm),
    finish() { if (mine) log(`Me: ${mine}`); mine = ""; member.finish(); },
    get speaking() { return member.speaking; }, get mayStart() { return member.mayStart; },
    get state() { return member.state; }, who: (id: number) => member.who(id),
  };
  const me = member.who(member.state.you);
  try {
    await brain.start(seat);
  } catch (error) {
    await member.leave();
    await client.close();
    throw error;
  }
  ready = true;
  for (const work of early.splice(0)) work();
  log(`In the conversation as ${me?.name}, over ${over === "realtime" ? "realtime" : "tools and Events"}. Answers come from: ${brain.label}.`);
  return {
    member, client,
    async stop() {
      brain.stop();
      await member.leave();
      await client.close();
    },
  };
}
