import type { RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { EventsError, type EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import type { Conversation, Joined, Outlet } from "./conversation.js";
import { BasisSchema, CONVERSATION_BY_EVENTS, CONVERSATION_PLACE, ItemSchema, ParticipantMessageSchema, type ByEvents, type Item, type ServerMessage } from "./protocol.js";

export { Conversation, DEFAULT_RULES, REFUSALS, type Attempt, type ConversationOptions, type Refusal, type Joined, type Outlet } from "./conversation.js";

/**
 * Joins a participant over a realtime connection. Pass what the connection receives to the result.
 * With `track`, sound goes to a WebRTC track that the server keeps, and not into binary frames.
 */
export function joinOverRealtime(
  conversation: Conversation, id: number, connection: RealtimeServerConnection,
  track?: { sound: (frame: Uint8Array) => void; message: (message: ServerMessage) => void },
) {
  // Sound that waits is late sound, so a slow receiver misses some instead.
  const joined = conversation.join(id, {
    send: (message) => { connection.sendApp(message); track?.message(message); },
    ...(track ? { sound: track.sound } : connection.profile === "websocket" && {
      sound: (frame: Uint8Array) => { if (connection.bufferedAmount < 64 * 1024) connection.sendBinary(frame); },
    }),
  });
  connection.signal.addEventListener("abort", () => joined.lost(), { once: true });
  return {
    joined,
    app(payload: unknown) {
      const message = ParticipantMessageSchema.safeParse(payload);
      if (message.success) joined.receive(message.data);
      return message.success;
    },
    binary: (bytes: Uint8Array) => joined.sound(bytes),
  };
}

/** From which place a tool call comes, and what its sender knew. The server still checks that the place is the caller's. */
export function placeOf(meta: unknown) {
  return z.object({ [CONVERSATION_PLACE]: BasisSchema.loose() }).safeParse(meta).data?.[CONVERSATION_PLACE];
}

const SOUND_GROUP_MS = 60;
const MAX_EARLY = 200;

/** The same conversation by one tool and two Events, for hosts without realtime. */
export function conversationByEvents(options: {
  events: EventsExtension;
  /** Prefix for the tool and the Events. */
  name: string;
  /** Finds the participant that a seat belongs to. Undefined for an unknown seat, or one of another caller. */
  seat: (seat: string, principal: string | null) => { conversation: Conversation; id: number } | undefined;
  soundGroupMs?: number;
}) {
  const { events, name, seat: find, soundGroupMs = SOUND_GROUP_MS } = options;
  const tool = `${name}_send`;
  const names = { messages: `${name}.message`, sound: `${name}.sound` };
  const inputSchema = z.object({ seat: z.string() });
  const payloadSchema = z.object({ to: z.string(), items: z.array(ItemSchema) });
  /** A participant by seat. Its subscriptions and calls come and go. */
  const lines = new Map<string, { joined: Joined; next: number; early: Map<number, Item[]>; subscriptions: Set<string> }>();
  const definition = {
    emitOnly: true as const, inputSchema, payloadSchema,
    match: (_ctx: unknown, event: { data: z.infer<typeof payloadSchema> }, args: { seat: string }) => event.data.to === args.seat,
  };
  const messages = events.registerEvent(names.messages, {
    ...definition, description: "What happens in the conversation, for one seat.",
    onSubscribe: ({ principal, subscriptionId }, { seat }) => { allow(seat, principal); line(seat).subscriptions.add(subscriptionId); },
    onUnsubscribe: ({ subscriptionId }, { seat }) => {
      const open = lines.get(seat);
      // The host left, or lost its connection. If it subscribes again soon, its turn continues.
      if (open?.subscriptions.delete(subscriptionId) && !open.subscriptions.size) open.joined.away();
    },
  });
  const sounds = events.registerEvent(names.sound, { ...definition, replay: false, description: "The sound of the others, for one seat.",
    onSubscribe: ({ principal }, { seat }) => allow(seat, principal),
  });

  function allow(seat: string, principal: string | null) {
    if (!find(seat, principal)) throw new EventsError("notFound", "Unknown seat.");
  }

  function line(seat: string) {
    const existing = lines.get(seat);
    if (existing) return existing;
    const place = find(seat, null);
    if (!place) throw new Error("Unknown seat.");
    let waiting: Item[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outlet: Outlet = {
      send: (message) => void messages.emit({ data: { to: seat, items: [message] } }),
      sound(frame) {
        waiting.push(Buffer.from(frame).toString("base64"));
        const flush = () => {
          timer = undefined;
          void sounds.emit({ data: { to: seat, items: waiting } });
          waiting = [];
        };
        if (soundGroupMs === 0) flush();
        else timer ??= setTimeout(flush, soundGroupMs);
      },
    };
    const created = { joined: place.conversation.join(place.id, outlet), next: 1, early: new Map<number, Item[]>(), subscriptions: new Set<string>() };
    lines.set(seat, created);
    return created;
  }

  return {
    /** For the `_meta` of the tool result that gives the seat. */
    reference: (seat: string) => ({ [CONVERSATION_BY_EVENTS]: { tool, ...names, arguments: { seat } } satisfies ByEvents }),
    /** The seat is gone. Tell its host. */
    end(seat: string) {
      for (const id of lines.get(seat)?.subscriptions ?? []) void messages.terminate(new EventsError("forbidden", "The seat was taken back."), { subscriptionId: id });
      lines.delete(seat);
    },
    registerTool(server: McpServer, principalOf: (ctx: never) => string | null = () => null) {
      server.registerTool(tool, {
        title: "Take part in the conversation",
        description: "For hosts that hold a conversation by tools and Events. Not for a model to call.",
        inputSchema: z.object({ seat: z.string(), n: z.number().int().positive(), items: z.array(ItemSchema).max(500) }),
        annotations: { destructiveHint: false },
        _meta: { ui: { visibility: ["app"] } },
      }, async ({ seat, n, items }, ctx) => {
        if (!find(seat, principalOf(ctx as never))) return { isError: true, content: [{ type: "text" as const, text: "Unknown seat." }] };
        const to = line(seat);
        // Calls travel separately and can overtake each other.
        if (n >= to.next && to.early.size < MAX_EARLY) to.early.set(n, items);
        for (let ready; (ready = to.early.get(to.next)); ) {
          to.early.delete(to.next);
          to.next += 1;
          for (const item of ready) {
            if (typeof item === "string") { to.joined.sound(new Uint8Array(Buffer.from(item, "base64"))); continue; }
            const message = ParticipantMessageSchema.safeParse(item);
            if (message.success) to.joined.receive(message.data);
          }
        }
        return { content: [] };
      });
    },
  };
}
