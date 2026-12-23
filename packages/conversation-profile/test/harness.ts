import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { openHost } from "@mcp-realtime/demo-state/testing";
import { listSources } from "@mcp-realtime/ext-realtime/client";
import { RealtimeRegistry, startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { McpServer } from "@modelcontextprotocol/server";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import { z } from "zod";
import {
  CONVERSATION, Member, byEventsReference, overEvents, overRealtime, placeMeta, type Basis, type Cut, type OpenLink, type SoundFrame,
} from "../src/index.js";
import { Conversation, conversationByEvents, joinOverRealtime, placeOf, type Attempt, type ConversationOptions } from "../src/server.js";

export const ways = ["realtime", "tools and Events"] as const;
export type Way = typeof ways[number];

/** How long an action can still be stopped. */
export const ACT_MS = 400;

/** A server with one conversation, and agents that join it over a real connection. */
export async function start(t: TestContext, way: Way, options: ConversationOptions = {}) {
  /** What really happened, in order, and how each attempt ended. */
  const done: string[] = [];
  const attempts: Attempt<string>[] = [];
  const wasted: Array<{ chars: number; ms: number }> = [];
  const conversation = new Conversation({ onWasted: (_from, amount) => wasted.push(amount), ...options });
  const registry = new RealtimeRegistry();
  const events = new EventsExtension({ emitBuffer: { maxEvents: 10_000, maxAgeMs: 600_000 } });
  const seatOf = (seat: unknown) => conversation.has(Number(seat)) ? { conversation, id: Number(seat) } : undefined;
  const byEvents = conversationByEvents({ events, name: "talk", seat: seatOf });
  const joined = new Map<string, ReturnType<typeof joinOverRealtime>>();
  const connections = new Set<{ end: (reason: "revoked") => Promise<void>; seat: number }>();
  registry.registerSource({ id: "talk", title: "Talk", profiles: ["websocket"], interactions: [CONVERSATION], data: ["app"] }, {
    authorize: ({ params }) => params.seat === undefined || seatOf(params.seat) !== undefined,
    onConnect(connection) {
      joined.set(connection.connectionId, joinOverRealtime(conversation, Number(connection.params.seat), connection));
      connections.add({ end: (reason) => connection.end(reason), seat: Number(connection.params.seat) });
    },
    onApp: ({ connectionId }, payload) => void joined.get(connectionId)!.app(payload),
    onBinary: ({ connectionId }, bytes) => joined.get(connectionId)!.binary(bytes),
  });
  const running = await startRealtimeMcpServer({
    name: "test", port: 0, host: "127.0.0.1", registry,
    createMcpServer() {
      const server = new McpServer({ name: "test", version: "1" }, { extensions: [registry.createServerExtension(), events] });
      byEvents.registerTool(server);
      // An ordinary tool with an effect. It is the same however the conversation travels.
      server.registerTool("set_version", { inputSchema: z.object({ version: z.string() }) }, async ({ version }, { mcpReq }) => {
        const place = placeOf(mcpReq._meta);
        if (!place) return { isError: true, content: [{ type: "text" as const, text: "Join first." }] };
        const attempt = await conversation.attempt(Number(place.seat), place, {
          waitMs: ACT_MS, signal: mcpReq.signal, commit: () => { done.push(version); return version; },
        });
        attempts.push(attempt);
        return { ...(!attempt.done && { isError: true }), content: [{ type: "text" as const, text: attempt.done ? "Done." : attempt.reason }], structuredContent: { ...attempt } };
      });
      return server;
    },
  });
  t.after(async () => { conversation.close(); await running.close(); });
  const url = `http://127.0.0.1:${(running.httpServer.address() as AddressInfo).port}/mcp`;

  async function join(name: string, kind: "agent" | "person" = "agent") {
    const { id } = conversation.add({ name, kind, actsFor: "ada" });
    const extension = new EventsClientExtension();
    const { client } = await openHost(t, url, { extensions: [extension] });
    const seat = String(id);
    const open: OpenLink = way === "realtime"
      ? overRealtime(client, (await listSources(client))[0]!, { seat }, WebSocket)
      : overEvents(client, extension, byEventsReference({ _meta: byEvents.reference(seat) })!);
    const heard = new Map<string, string>();
    const cuts: Cut[] = [];
    const stopped: Array<Cut & { unsent: string }> = [];
    const sound: SoundFrame[] = [];
    let end: string | undefined;
    const member = await Member.join(open, {
      onSaid: ({ from, turn, at, delta }) => {
        const key = `${from}/${turn}`;
        assert.equal(heard.get(key)?.length ?? 0, at, "Words arrive once and in order");
        heard.set(key, (heard.get(key) ?? "") + delta);
      },
      onCut: (cut) => cuts.push(cut),
      onStopped: (cut, unsent) => stopped.push({ ...cut, unsent }),
      onSound: (frame) => sound.push(frame),
      onEnd: (reason) => { end = reason; },
    });
    t.after(() => member.leave());
    /** Calls the tool as a host would, with what the agent knew when it decided. */
    const act = async (version: string, basis: Basis = member.basis, signal?: AbortSignal) => {
      const result = await client.callTool({ name: "set_version", arguments: { version }, _meta: placeMeta({ seat }, basis) }, { signal });
      return (result.structuredContent as { reason?: string } | undefined)?.reason ?? "done";
    };
    return { id, seat, act, client, member, heard, cuts, stopped, sound, ended: () => end };
  }
  const dropConnections = async () => { running.httpServer.closeAllConnections(); for (const socket of running.wss.clients) socket.terminate(); };
  return { conversation, join, done, attempts, wasted, byEvents, connections, dropConnections };
}

