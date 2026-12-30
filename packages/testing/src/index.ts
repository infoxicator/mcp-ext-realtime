import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  connectSource, createRealtimeClientExtension, followState, getRealtimeReference, listSources, type RealtimeConnection,
} from "@mcp-realtime/ext-realtime/client";
import { startRealtimeMcpServer, type StartRealtimeMcpServerOptions } from "@mcp-realtime/ext-realtime/server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MediaStreamTrack, RTCPeerConnection, useOPUS, useVP8, type RtpPacket } from "werift";
import WebSocket from "ws";

export async function until<T>(check: () => T | Promise<T>, what: string | (() => string), timeout = 15_000): Promise<NonNullable<T>> {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${typeof what === "string" ? what : what()}`);
    await delay(25);
  }
}

/**
 * Runs an MCP server on a free port. With `accounts`, a bearer token is the caller's account name, as if
 * a real server had verified it.
 */
export async function serve(
  t: TestContext,
  { accounts = false, ...options }: Omit<StartRealtimeMcpServerOptions, "name" | "port" | "host"> & { accounts?: boolean; port?: number },
) {
  if (accounts) options.registry.identifyCaller = (auth) => String(auth?.extra?.account);
  const running = await startRealtimeMcpServer({
    port: 0, ...options, name: "test", host: "127.0.0.1",
    ...(accounts && {
      authenticate: (req) => {
        const token = req.get("authorization")?.replace("Bearer ", "");
        return token ? { token, clientId: "test-host", scopes: [], extra: { account: token } } : undefined;
      },
    }),
  });
  t.after(() => running.close());
  const url = `http://127.0.0.1:${(running.httpServer.address() as AddressInfo).port}`;
  return { url, host: (account = "ada") => openHost(t, `${url}/mcp`, account) };
}

export type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
export const textOf = (result: { content?: unknown }) =>
  (result.content as Array<{ type: string; text?: string }>).flatMap(({ text }) => text ?? []).join("\n");

/** Hosts with the extension unless `realtime` is false. */
export async function openHost(t: TestContext, url: string, account = "ada", realtime = true) {
  const client = new Client({ name: "test-host", version: "1" }, {
    versionNegotiation: { mode: "auto" }, extensions: realtime ? [createRealtimeClientExtension()] : [],
  });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${account}` } },
  }));
  t.after(() => client.close());
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });

  /** Follows the reference in a tool result, the way a host does: with no knowledge of the server. */
  async function follow(result: ToolResult, tracks: MediaStreamTrack[] = [], profile?: "webrtc" | "websocket") {
    const reference = getRealtimeReference(result);
    if (!reference) throw new Error("The tool result does not refer to a source.");
    const source = (await listSources(client)).find(({ id }) => id === reference.sourceId);
    if (!source) throw new Error(`Source ${reference.sourceId} is not listed.`);
    const packets: Record<string, RtpPacket[]> = { audio: [], video: [] };
    const connection = await connectSource(client, source, {
      profile, params: reference.params, tracks: tracks as never, WebSocket: WebSocket as never,
      createPeer: () => {
        const peer = new RTCPeerConnection({ bundlePolicy: "max-bundle", codecs: { audio: [useOPUS()], video: [useVP8()] } });
        peer.onTrack.subscribe((track) => track.onReceiveRtp.subscribe((packet) => { packets[track.kind].push(packet); }));
        return peer as never;
      },
    });
    t.after(() => connection.close());
    const watched = watch(connection);
    const resource = source.stateResource ? await subscribe(source.stateResource) : [];
    /** Waits until the observations and the subscribed resource both say this, in the same words. */
    const bothSay = (pattern: RegExp) => until(() => {
      const [a, b] = [watched.observations.at(-1), resource.at(-1)];
      return a !== undefined && a === b && pattern.test(a) ? a : undefined;
    }, () => `both paths to match ${pattern}, got ${JSON.stringify([watched.observations.at(-1), resource.at(-1)])}`);
    return { ...watched, resource, bothSay, connection, packets, source };
  }

  /** Follows a source's state resource. Needs no connection, and works without the extension. */
  async function subscribe(stateResource: string) {
    const texts: string[] = [];
    const state = await followState(client, { stateResource });
    t.after(() => state.close());
    if (state.observation) texts.push(textOf(state.observation));
    state.onObservation((observation) => texts.push(textOf(observation)));
    return texts;
  }
  return { client, call, follow, subscribe };
}

export type Host = Awaited<ReturnType<typeof openHost>>;

/** Collects what the server says on a connection. */
function watch(connection: RealtimeConnection) {
  const observations: string[] = [];
  const app: unknown[] = [];
  connection.onObservation((observation) => observations.push(textOf(observation)));
  connection.onApp((payload) => app.push(payload));
  return {
    observations, app,
    /** Resolves to the first observation after `from` that matches. */
    observation: (pattern: RegExp, from = 0) =>
      until(() => observations.slice(from).find((text) => pattern.test(text)), () => `an observation like ${pattern}, got ${JSON.stringify(observations)}`),
  };
}

/** Enough VP8 payload to hold real pictures, including at least one key frame. */
export async function assertVideo({ packets }: { packets: Record<string, RtpPacket[]> }) {
  await until(() => {
    const bytes = packets.video.reduce((sum, { payload }) => sum + payload.length, 0);
    return packets.video.length > 30 && bytes > 5_000;
  }, "VP8 video", 40_000);
}
