// The same conversation reached in three ways, over real connections with a delay. Every way uses the same agreement
// (packages/conversation-profile), so the rules, the recovery and the stop message are equally careful.
import type { AddressInfo } from "node:net";
import { createRealtimeClientExtension, listSources } from "@mcp-realtime/ext-realtime/client";
import { RealtimeRegistry, startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import {
  CONVERSATION, Member, byEventsReference, overEvents, overRealtime, placeMeta, type Basis, type MemberEvents, type OpenLink, type Rules,
} from "@mcp-realtime/conversation-profile";
import { Conversation, conversationByEvents, joinOverRealtime, placeOf, type Attempt } from "@mcp-realtime/conversation-profile/server";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { McpServer } from "@modelcontextprotocol/server";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import WebSocket from "ws";
import { z } from "zod";
import { connect } from "../lib/mcp.js";
import { Link } from "../lib/net.js";

export type Way = "finished" | "events" | "events-20" | "realtime";
export const WAYS: Record<Way, string> = {
  finished: "Tools and Events, finished messages only",
  events: "Tools and Events, live",
  "events-20": "The same, with each 20 ms of sound sent alone",
  realtime: "Realtime",
};

/**
 * What the server checks before a simulated action happens. In every case the agent's host can cancel its own call.
 * - none: nothing. It waits, and then it happens.
 * - control: that no person stepped in since the agent decided.
 * - all: that, and that nobody said anything since. This is what the profile does.
 */
export type Checks = "none" | "control" | "all";
/** One action, and when the server knew how it ended. */
export interface Acted { version: string; from: number; at: number; done: boolean; reason?: string }

export async function openTable(way: Way, rttMs: number, rules: Partial<Rules> = {}, act: { waitMs: number; checks: Checks } = { waitMs: 0, checks: "all" }) {
  /** When the server got the first words of each turn, by speaker. */
  const spokeAt = new Map<number, number>();
  /** When the server first refused someone who wanted to speak, by speaker. */
  const triedAt = new Map<number, number>();
  const conversation = new Conversation({ rules, onWasted: (from) => { if (!triedAt.has(from)) triedAt.set(from, performance.now()); }, onMessage: (message) => { if (message.type === "conversation/said" && message.at === 0) spokeAt.set(message.from, performance.now()); } });
  const acted: Acted[] = [];
  /** What this server does itself for the weaker checks. */
  const naive = (basis: Basis, signal: AbortSignal) => new Promise<Attempt<void>>((resolve) => {
    const end = (attempt: Attempt<void>) => { clearTimeout(timer); resolve(attempt); };
    signal.addEventListener("abort", () => end({ done: false, reason: "withdrawn" }), { once: true });
    const timer = setTimeout(() => {
      const { control } = conversation;
      if (act.checks === "control" && (control.by === "person" || control.number !== basis.control)) return end({ done: false, reason: "outdated" });
      end({ done: true, result: undefined });
    }, act.waitMs);
  });
  const registry = new RealtimeRegistry();
  const events = new EventsExtension({ emitBuffer: { maxEvents: 20_000, maxAgeMs: 600_000 } });
  const seatOf = (seat: unknown) => conversation.has(Number(seat)) ? { conversation, id: Number(seat) } : undefined;
  const byEvents = conversationByEvents({ events, name: "table", seat: seatOf, ...(way === "events-20" && { soundGroupMs: 0 }) });
  const joined = new Map<string, ReturnType<typeof joinOverRealtime>>();
  registry.registerSource({ id: "table", title: "Table", profiles: ["websocket"], interactions: [CONVERSATION], data: ["app"] }, {
    onConnect: (connection) => { joined.set(connection.connectionId, joinOverRealtime(conversation, Number(connection.params.seat), connection)); },
    onApp: ({ connectionId }, payload) => { joined.get(connectionId)!.app(payload); },
    onBinary: ({ connectionId }, bytes) => joined.get(connectionId)!.binary(bytes),
  });
  const server = await startRealtimeMcpServer({
    name: "table", port: 0, host: "127.0.0.1", registry,
    createMcpServer() {
      const mcp = new McpServer({ name: "table", version: "1" }, { extensions: [registry.createServerExtension(), events] });
      byEvents.registerTool(mcp);
      mcp.registerTool("install", { inputSchema: z.object({ version: z.string() }) }, async ({ version }, { mcpReq }) => {
        const place = placeOf(mcpReq._meta)!;
        const from = Number(place.seat);
        const attempt = act.checks === "all"
          ? await conversation.attempt(from, place, { waitMs: act.waitMs, signal: mcpReq.signal, commit: () => {} })
          : await naive(place, mcpReq.signal);
        acted.push({ version, from, at: performance.now(), done: attempt.done, ...(!attempt.done && { reason: attempt.reason }) });
        return { ...(!attempt.done && { isError: true }), content: [], structuredContent: { ...attempt } };
      });
      return mcp;
    },
  });
  const port = (server.httpServer.address() as AddressInfo).port;
  const closing: Array<() => Promise<unknown>> = [];

  async function join(name: string, listeners: MemberEvents, kind: "agent" | "person" = "agent") {
    const { id } = conversation.add({ name, kind, actsFor: "test" });
    const link = await Link.create(port, rttMs);
    const extension = new EventsClientExtension();
    const client = await connect(link.url(), [extension, createRealtimeClientExtension()]);
    client.onerror = () => {};
    const seat = String(id);
    const open: OpenLink = way === "realtime"
      ? overRealtime(client, (await listSources(client))[0]!, { seat }, WebSocket)
      : overEvents(client, extension, byEventsReference({ _meta: byEvents.reference(seat) })!, way === "events-20" ? 0 : undefined);
    const member = await Member.join(open, listeners);
    closing.push(async () => { await member.leave(); await client.close(); await link.close(); });
    /** An ordinary tool call, the same in every way. Undefined if the answer was lost. */
    const install = async (version: string, basis = member.basis, signal?: AbortSignal) => {
      const result = await client.callTool({ name: "install", arguments: { version }, _meta: placeMeta({ seat }, basis) }, { signal }).catch(() => undefined);
      return result?.structuredContent as Attempt<unknown> | undefined;
    };
    return { id, member, link, install };
  }
  return {
    conversation, join, acted, spokeAt, triedAt,
    async close() {
      await Promise.allSettled(closing.map((close) => close()));
      conversation.close();
      await server.close();
    },
  };
}
export type Table = Awaited<ReturnType<typeof openTable>>;
