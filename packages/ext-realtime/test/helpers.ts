import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { MediaStreamTrack as WeriftTrack, RTCPeerConnection as WeriftPeer, RtpBuilder, useOPUS, useVP8 } from "werift";
import WebSocket from "ws";
import { connectSource, createRealtimeClientExtension, type ConnectSourceOptions, type RealtimeConnection } from "../src/client.js";
import type { RealtimeSource } from "../src/protocol.js";
import {
  RealtimeRegistry, startRealtimeMcpServer, type RealtimeRegistryOptions, type RealtimeServerConnection, type RealtimeSourceHandlers,
  type StartRealtimeMcpServerOptions,
} from "../src/server.js";

// These two do not declare live state. Tests publish observations on their connections by hand.
export const socketSource: RealtimeSource = {
  id: "state", title: "State", profiles: ["websocket"], data: ["app"],
};
export const peerSource: RealtimeSource = {
  id: "camera", title: "Camera", profiles: ["webrtc"], data: ["app"],
  media: [{ kind: "video", direction: "server-to-host" }],
};
export const voiceSource: RealtimeSource = {
  id: "voice", title: "Voice", profiles: ["webrtc"], data: ["app"],
  media: [{ kind: "audio", direction: "server-to-host" }, { kind: "audio", direction: "host-to-server" }],
};
export const text = (value: string) => [{ type: "text" as const, text: value }];

export async function until<T>(check: () => T, timeout = 5_000): Promise<NonNullable<T>> {
  const start = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${check}`);
    await delay(10);
  }
}

/** Starts an MCP server. A bearer token is the account's name, optionally with a suffix: "ada" and "ada/2" are one account. */
export async function serve(
  t: TestContext,
  source: RealtimeSource,
  handlers: RealtimeSourceHandlers = {},
  options: RealtimeRegistryOptions & Pick<StartRealtimeMcpServerOptions, "authenticate"> & { expiresAt?: () => number } = {},
) {
  const registry = new RealtimeRegistry({ identifyCaller: (auth) => auth?.extra?.account as string, ...options });
  const opened: RealtimeServerConnection[] = [];
  const closed: RealtimeServerConnection[] = [];
  registry.registerSource(source, {
    ...handlers,
    async onPeer(connection, peer) {
      if (handlers.onPeer) return handlers.onPeer(connection, peer);
      peer.addTransceiver(new WeriftTrack({ kind: "video" }), { direction: "sendonly" });
    },
    onConnect(connection) {
      opened.push(connection);
      return handlers.onConnect?.(connection);
    },
    onClose(connection) {
      closed.push(connection);
      return handlers.onClose?.(connection);
    },
  });
  const running = await startRealtimeMcpServer({
    name: "test", port: 0, host: "127.0.0.1", registry,
    createMcpServer: () => new McpServer({ name: "test", version: "1" }, { extensions: [registry.createServerExtension()] }),
    authenticate: (req): AuthInfo | undefined => {
      const token = req.get("authorization")?.replace("Bearer ", "");
      return token
        ? { token, clientId: "test-host", scopes: [], expiresAt: options.expiresAt?.(), extra: { account: token.split("/")[0] } }
        : undefined;
    },
    ...("authenticate" in options && { authenticate: options.authenticate }),
  });
  t.after(() => running.close());
  const url = `http://127.0.0.1:${(running.httpServer.address() as AddressInfo).port}`;
  const client = async (token = "ada") => {
    const client = new Client({ name: "test", version: "1" }, {
      versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()],
    });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }));
    t.after(() => client.close());
    return client;
  };
  return { registry, running, url, opened, closed, client };
}

export function connect(client: Client, source: RealtimeSource, options: ConnectSourceOptions = {}): Promise<RealtimeConnection> {
  return connectSource(client, source, { WebSocket: WebSocket as never, createPeer: () => createPeer() as never, ...options });
}

// Without max-bundle, werift leaves the sockets of the transport it does not use open.
export const createPeer = () => new WeriftPeer({ bundlePolicy: "max-bundle", codecs: { audio: [useOPUS()], video: [useVP8()] } });

/** Sends a packet every 20 ms until the test ends. */
export function playTrack(t: TestContext, kind: "audio" | "video") {
  const track = new WeriftTrack({ kind });
  const builder = new RtpBuilder({ between: 20, clockRate: 48_000 });
  const timer = setInterval(() => track.writeRtp(builder.create(Buffer.from([1, 2, 3]))), 20);
  t.after(() => clearInterval(timer));
  return track;
}

/** Upgrades with a raw ticket. Resolves to the selected subprotocol or the HTTP status that refused it. */
export function upgrade(url: string, protocols: string[]): Promise<{ status?: number; protocol?: string; socket: WebSocket }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, protocols);
    socket.on("open", () => resolve({ protocol: socket.protocol, socket }));
    socket.on("unexpected-response", (_request, response) => {
      resolve({ status: response.statusCode, socket });
      response.destroy();
    });
    socket.on("error", reject);
  });
}
