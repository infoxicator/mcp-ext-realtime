// The same conversation reached in three ways, over real connections with a delay. Every way uses the same agreement
// (packages/conversation-profile), so the rules, the recovery and the stop message are equally careful.
import type { AddressInfo } from "node:net";
import { createRealtimeClientExtension, listSources } from "@mcp-realtime/ext-realtime/client";
import { RealtimeRegistry, startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import {
  CONVERSATION, Member, byEventsReference, overEvents, overRealtime, type MemberEvents, type OpenLink, type Rules,
} from "@mcp-realtime/conversation-profile";
import { Conversation, conversationByEvents, joinOverRealtime } from "@mcp-realtime/conversation-profile/server";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { McpServer } from "@modelcontextprotocol/server";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import WebSocket from "ws";
import { connect } from "../lib/mcp.js";
import { Link } from "../lib/net.js";

export type Way = "finished" | "events" | "events-20" | "realtime";
export const WAYS: Record<Way, string> = {
  finished: "Tools and Events, finished messages only",
  events: "Tools and Events, live",
  "events-20": "The same, with each 20 ms of sound sent alone",
  realtime: "Realtime",
};

export async function openTable(way: Way, rttMs: number, rules: Partial<Rules> = {}) {
  const conversation = new Conversation({ rules });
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
    return { id, member, link };
  }
  return {
    conversation, join,
    async close() {
      await Promise.allSettled(closing.map((close) => close()));
      conversation.close();
      await server.close();
    },
  };
}
export type Table = Awaited<ReturnType<typeof openTable>>;
