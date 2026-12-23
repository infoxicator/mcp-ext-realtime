import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  connectSource, createRealtimeClientExtension, followState, getRealtimeReference, listSources, type RealtimeConnection,
} from "@mcp-realtime/ext-realtime/client";
import { startRealtimeMcpServer, type StartRealtimeMcpServerOptions } from "@mcp-realtime/ext-realtime/server";
import { Client, StreamableHTTPClientTransport, type ClientExtension } from "@modelcontextprotocol/client";
import WebSocket from "ws";

export async function until<T>(check: () => T | Promise<T>, what: string | (() => string), timeout = 5_000): Promise<NonNullable<T>> {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${typeof what === "string" ? what : what()}`);
    await delay(20);
  }
}

export type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
export const textOf = (result: { content?: unknown }) =>
  (result.content as Array<{ text?: string }>).flatMap(({ text }) => text ?? []).join("\n");

/** Runs an MCP server on a free port. A bearer token is the caller's account name, as if it had been verified. */
export async function serve(t: TestContext, options: Omit<StartRealtimeMcpServerOptions, "name" | "port" | "host" | "authenticate">) {
  options.registry.identifyCaller = (auth) => String(auth?.extra?.account);
  const running = await startRealtimeMcpServer({
    ...options, name: "test", port: 0, host: "127.0.0.1",
    authenticate: (req) => {
      const token = req.get("authorization")?.replace("Bearer ", "");
      return token ? { token, clientId: "test-host", scopes: [], extra: { account: token } } : undefined;
    },
  });
  t.after(() => running.close());
  const url = `http://127.0.0.1:${(running.httpServer.address() as AddressInfo).port}/mcp`;
  return {
    url,
    host: (account = "ada") => openHost(t, url, { account }),
    /** A host with only today's MCP. */
    plainHost: (account = "ada") => openHost(t, url, { account, realtime: false }),
  };
}

/** Collects one state, oldest first. */
export class Updates {
  readonly texts: string[] = [];

  get latest() { return this.texts.at(-1) ?? ""; }

  until(pattern: RegExp, from = 0) {
    return until(() => this.texts.slice(from).find((text) => pattern.test(text)), () => `${pattern}, got: ${this.latest}`);
  }
}

interface HostOptions { account?: string; realtime?: boolean; extensions?: ClientExtension[] }

/** A host with no UI and no code for a particular server. */
export async function openHost(t: { after: (fn: () => Promise<void>) => void }, url: string, options: HostOptions = {}) {
  const { account, realtime = true, extensions = [] } = options;
  const client = new Client({ name: "test-host", version: "1" }, {
    versionNegotiation: { mode: "auto" }, extensions: [...extensions, ...(realtime ? [createRealtimeClientExtension()] : [])],
  });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), account
    ? { requestInit: { headers: { Authorization: `Bearer ${account}` } } } : {}));
  t.after(() => client.close());

  const read = async (uri: string) => ((await client.readResource({ uri })).contents[0] as { text: string }).text;

  /** Follows a resource with a subscription. Needs only today's MCP. */
  async function subscribe(uri: string) {
    const updates = new Updates();
    const followed = await followState(client, { stateResource: uri });
    t.after(() => followed.close());
    updates.texts.push(textOf(followed.observation!));
    followed.onObservation((observation) => updates.texts.push(textOf(observation)));
    return updates;
  }

  async function connect(sourceId: string, params?: Record<string, unknown>) {
    const source = (await listSources(client)).find(({ id }) => id === sourceId);
    if (!source) throw new Error(`Source ${sourceId} is not listed.`);
    const connection: RealtimeConnection = await connectSource(client, source, {
      // There is no WebRTC here. A source with sound may offer both.
      profile: source.profiles.includes("websocket") ? "websocket" : undefined, params, WebSocket: WebSocket as never,
    });
    t.after(() => connection.close());
    const app: unknown[] = [];
    const observations = new Updates();
    connection.onApp((payload) => app.push(payload));
    connection.onObservation((observation) => observations.texts.push(textOf(observation)));
    return { source, connection, app, observations, send: (payload: unknown) => connection.sendApp(payload) };
  }

  return {
    client, read, subscribe, connect,
    /** Subscribes to the resource that a tool result links to, as a host without the extension can. */
    async subscribeLinked(result: ToolResult) {
      const link = (result.content as Array<{ type: string; uri?: string }>).find(({ type }) => type === "resource_link");
      if (!link?.uri) throw new Error("The tool result does not link to a resource.");
      return subscribe(link.uri);
    },
    call: (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }),
    /** Follows the reference in a tool result, and subscribes to the state of the source it names. */
    async follow(result: ToolResult) {
      const reference = getRealtimeReference(result);
      if (!reference) throw new Error("The tool result does not refer to a source.");
      const live = await connect(reference.sourceId, reference.params);
      if (!live.source.stateResource) throw new Error(`Source ${live.source.id} names no state resource.`);
      return { ...live, resource: await subscribe(live.source.stateResource) };
    },
  };
}

/** Waits until both ways hold the same text, matching the pattern. */
export async function sameState(followed: { resource: Updates; observations: Updates }, pattern: RegExp): Promise<string> {
  const { resource, observations } = followed;
  await until(() => pattern.test(resource.latest) && resource.latest === observations.latest,
    () => `the same state both ways, matching ${pattern}.\nResource: ${resource.latest}\nObservation: ${observations.latest}`);
  return resource.latest;
}
