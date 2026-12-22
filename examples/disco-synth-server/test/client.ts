import assert from "node:assert/strict";
import {
  connectSource, createRealtimeClientExtension, listSources, type RealtimeConnection,
} from "@mcp-realtime/ext-realtime/client";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SOURCE_ID, serverMessage, type SynthCommand, type SynthMessage } from "../src/protocol.js";

export async function connectClient(port: number): Promise<Client> {
  const client = new Client(
    { name: "disco-test", version: "1.0.0" },
    { versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()] },
  );
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  return client;
}

/** A headless listener that folds state patches exactly as the app and model bridge do. */
export class Listener {
  readonly messages: SynthMessage[] = [];
  private readonly waiters = new Set<() => void>();

  private constructor(readonly session: RealtimeConnection) {
    session.onApp((payload) => {
      this.messages.push(serverMessage.parse(payload));
      for (const check of this.waiters) check();
    });
  }

  static async open(client: Client): Promise<Listener> {
    const source = (await listSources(client)).find(({ id }) => id === SOURCE_ID);
    assert.ok(source);
    const listener = new Listener(await connectSource(client, source));
    listener.send({ type: "synth:sync" });
    await listener.next("synth:state", (message) => message.snapshot);
    return listener;
  }

  send(command: SynthCommand): void {
    this.session.sendApp(command);
  }

  get state() {
    let state = {};
    for (const message of this.messages) {
      if (message.type === "synth:state") state = message.snapshot ? message.patch : { ...state, ...message.patch };
    }
    return state;
  }

  /** Resolve with the first matching message received since `from`, waiting if needed. */
  next<T extends SynthMessage["type"]>(
    type: T, matches: (message: Extract<SynthMessage, { type: T }>) => boolean = () => true, from = 0,
  ): Promise<Extract<SynthMessage, { type: T }>> {
    return new Promise((resolve, reject) => {
      const find = () => this.messages.slice(from).find((message): message is Extract<SynthMessage, { type: T }> =>
        message.type === type && matches(message as Extract<SynthMessage, { type: T }>));
      const check = () => {
        const message = find();
        if (!message) return;
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(message);
      };
      const timer = setTimeout(() => {
        this.waiters.delete(check);
        reject(new assert.AssertionError({ message: `Timed out waiting for ${type}` }));
      }, 5_000);
      this.waiters.add(check);
      check();
    });
  }
}
