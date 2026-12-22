import type { Client } from "@modelcontextprotocol/client";
import type { EventsClientExtension, EventSubscription } from "@modelcontextprotocol/client/ext/events";
import type { OpenLink } from "./host.js";
import { parseServerMessage } from "./host.js";
import { ByEventsSchema, CONVERSATION_BY_EVENTS, type ByEvents, type Item } from "./protocol.js";

export function byEventsReference(result: { _meta?: Record<string, unknown> }): ByEvents | undefined {
  return ByEventsSchema.safeParse(result._meta?.[CONVERSATION_BY_EVENTS]).data;
}

/** The most requests a browser allows one server over HTTP/1.1. What must wait goes together in the next call. */
const MAX_CALLS = 6;
/** Sound is grouped, because each call costs a whole HTTP request. Less is faster and costs more. */
const SOUND_GROUP_MS = 60;

/** The same conversation by one tool and two Events. The SDK repairs a lost subscription, and calls are repeated. */
export function overEvents(client: Client, events: EventsClientExtension, reference: ByEvents, soundGroupMs = SOUND_GROUP_MS): OpenLink {
  return async ({ message, sound, lost }) => {
    const subscribe = (name: string) => events.subscribe<{ items: Item[] }>({ name, arguments: reference.arguments, delivery: "push" });
    const [messages, sounds] = await Promise.all([subscribe(reference.messages), subscribe(reference.sound)]);
    let closed = false;
    const read = async (subscription: EventSubscription<{ items: Item[] }>, take: (item: Item) => void) => {
      try {
        for await (const { data } of subscription) data.items.forEach(take);
      } catch { /* The client closed, or the server ended the subscription. */ }
      if (closed || subscription !== messages) return;
      closed = true;
      lost("revoked");
    };
    let n = 0;
    let active = 0;
    let waiting: Item[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!waiting.length || active >= MAX_CALLS) return;
      const items = waiting;
      waiting = [];
      n += 1;
      void call({ ...reference.arguments, n, items });
    };
    const call = async (args: Record<string, unknown>) => {
      active += 1;
      while (!closed) {
        // The answer can be lost after the call worked, so the server ignores a number it has seen.
        const result = await client.callTool({ name: reference.tool, arguments: args }).catch(() => undefined);
        if (result?.isError) {
          closed = true;
          return lost("revoked");
        }
        if (result) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      active -= 1;
      flush();
    };
    void read(messages, (item) => {
      const parsed = parseServerMessage(item);
      if (parsed) message(parsed);
    });
    void read(sounds, (item) => { if (typeof item === "string") sound(new Uint8Array(Buffer.from(item, "base64"))); });

    return {
      send: (item) => { waiting.push(item); flush(); },
      sound: (frame) => {
        waiting.push(Buffer.from(frame).toString("base64"));
        if (soundGroupMs === 0) flush();
        else timer ??= setTimeout(flush, soundGroupMs);
      },
      async close() {
        closed = true;
        clearTimeout(timer);
        await Promise.allSettled([messages.cancel(), sounds.cancel()]);
      },
    };
  };
}
