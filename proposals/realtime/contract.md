# Realtime prototype contract

This is what the prototype implements for [proposal.md](proposal.md). The proposal
explains why; this file is the reference for code. If code and this file disagree, fix one
of them and say which in the commit.

"MUST" and "MUST NOT" apply to the prototype only. This is not a SEP.

It covers the common lifecycle, media, and state for a model. A first interaction profile, for [terminals](profiles/terminal.md), is a separate experiment.
There is nothing yet for remote input or timed data, a common way to hand over control, shared time, or who may receive each stream. The proposal wants to explore those, so the
limits here, such as treating `app` messages as private, are choices of this prototype and not conclusions.

Every live source here uses a connection of its own. The proposal now treats that as one option ([question 12](discussion.md#12-does-every-live-interaction-need-its-own-connection)). What it calls a
binding is `profile` here. Interaction handles, control generations, participants, recovery rules and a confirmed private handover are ideas in the proposal, and **not in this contract**.

## Names

| Old | New |
| --- | --- |
| Extension `io.modelcontextprotocol/channels` | `io.modelcontextprotocol/realtime` (proposed ID, defined in one constant) |
| `channels/list`, `channels/open`, `channels/close` | `realtime/list`, `realtime/open`, `realtime/close` |
| Channel, channel ID | Source, `sourceId` |
| Session, `sessionId` | Connection, `connectionId` (prefix `rt_`) |
| `transport` | `profile` |
| Package `@mcp-realtime/ext-channels` in `packages/ext-channels` | `@mcp-realtime/ext-realtime` in `packages/ext-realtime` |
| WebSocket path `/channel/ws` | `/realtime/ws` |

No aliases for the old names. "Channel" stays only where it is another technology's term,
such as a WebRTC data channel.

## Capability negotiation and lifecycle

Following the [MCP Extensions Overview](https://modelcontextprotocol.io/extensions/overview#negotiation):

- The extension is optional and disabled by default; both client and server opt in by advertising `io.modelcontextprotocol/realtime` under `capabilities.extensions`.
- In protocol version `2026-07-28`, clients advertise it in `_meta["io.modelcontextprotocol/clientCapabilities"].extensions` and servers in `server/discover` (`result.capabilities.extensions`). In `2025-11-25`, both advertise it in `initialize`. The prototype supports both through `@modelcontextprotocol/server` and `@modelcontextprotocol/client`.
- The prototype currently advertises an empty settings object (`{}`). Per [Extension Evolution](https://modelcontextprotocol.io/extensions/overview#evolution), once published as an Experimental or Beta extension, any breaking change SHOULD add or increment a `revision` string in the settings object, and a peer that receives an unknown `revision` MUST NOT enable the extension. (Not yet implemented in this prototype.)
- Hosts that do not support the extension ignore `_meta["io.modelcontextprotocol/realtime"]` and degrade gracefully to ordinary tool results, state tools, and resources. *(Prototype gap: when a server does not advertise `realtime` but still returns that `_meta` key, the prototype host attempts to open it and appends a connection failure note to the tool result.)*

## Source

```ts
interface RealtimeSource {
  id: string;
  title: string;
  description?: string;
  profiles: Array<"webrtc" | "websocket">;
  media?: Array<{ kind: "audio" | "video"; direction: "server-to-host" | "host-to-server" }>;
  data?: Array<"observations" | "app">;
  interactions?: string[]; // experiment: ways to take part that both sides know, such as "terminal"
  stateResource?: string; // URI of a resource with the current state, for the model
  iceServers?: IceServer[]; // needed before the host creates its offer
}
```

`stateResource` and `observations` are two ways to give the model the same state. The group has not chosen
between them ([question 1](discussion.md#1-how-should-a-model-follow-the-current-state)), so the prototype supports
both. A source with live state MUST have a `stateResource`, and SHOULD also send observations so that the two
can be compared. Both MUST come from the same description of the state. The host subscribes to the resource,
reads it when it changes, and drops a read that a newer one has overtaken.

The `websocket` profile is also open for discussion ([question 2](discussion.md#2-webrtc-only-or-websocket-too)).

A source with `media` MUST offer `webrtc`. `websocket` is for sources with only `data`.

Removed from the old descriptor: `clientMessageSchema`, `serverMessageSchema`, `modelHints`,
`appUri`, `defaultParams`, `direction`. A tool that has an App already links to it in its own
`_meta.ui`.

## Handoff from a tool

A tool result refers to a source with:

```ts
_meta: { "io.modelcontextprotocol/realtime": { sourceId: string; params?: Record<string, unknown> } }
```

The host MUST recognize this itself. The model does not copy IDs into another call. The rest of
the result MUST be useful to a host without the extension.

## Methods

```ts
// realtime/list
params: {}
result: { sources: RealtimeSource[] }

// realtime/open
params:
  | { sourceId: string; profile: "webrtc"; offer: string; params?: Record<string, unknown> }
  | { sourceId: string; profile: "websocket"; params?: Record<string, unknown> }
result:
  | { connectionId: string; profile: "webrtc"; answer: string; authorizedUntil?: string }
  | { connectionId: string; profile: "websocket"; url: string; ticket: string;
      ticketExpiresAt: string; authorizedUntil?: string }

// realtime/close
params: { connectionId: string }
result: {}
```

- `offer` and `answer` are complete SDP with ICE candidates. The WebRTC data channel is created
  by the host with the label `mcp-realtime`.
- `realtime/close` on an unknown connection, or one that belongs to another caller, returns the
  same error in both cases.

## Messages on the connection

Text frames on the WebSocket or data channel are JSON, one of:

```ts
// Server to host. The complete current state, for the model. Replaces the previous one.
{ kind: "observation"; seq: number; content: ContentBlock[] }

// Either direction. Opaque to the host, which passes it between the server and the user's view,
// unless the source lists an interaction that the host knows.
{ kind: "app"; payload: unknown }

// Server to host. Last message before the server closes the connection.
{ kind: "ended"; reason: "token_expiry" | "insufficient_authorization" | "revoked" | "source_ended" }
```

Binary frames are always application data.

Rules for observations:

- Send one on connect, and again when the state changes in a way the model would care about.
- Describe state, not raw input: the terminal's screen, not its bytes; the selected text, not a
  cursor event.
- Keep them small. Send at most about two a second; coalesce the rest on the server.
- Text and image content only.
- An observation is for one connection. It MUST contain only what that caller may see, and can differ
  between callers.
- Older observations are dropped. If the model must know about a change, such as who made it, keep it in
  the state for a while ("Last changes: ..."), or use an Event if it must not be missed.

Rules for hosts:

- MUST NOT contain code for a particular source, server or `payload` shape. Shapes from an interaction in `interactions` are fine, because any server can use them.
- Keep only the latest observation, and give it to the model when the model can use it. An
  observation alone does not have to start a model turn; that is host policy.
- Mark observations as untrusted content from the server.

## Acting

- The model acts only through ordinary MCP tools. A tool result reports whether the action took
  effect, not whether it was sent.
- `app` messages from the host are input from the user's side. Servers MUST take who acted from the
  authorized caller, never from an `actor` field in a payload. The path is only a hint about whether the
  person or the model acted, because an App can also call tools. Servers MUST NOT use it to grant access.
- Every source has a tool that returns its current state, for hosts without this extension.

## Authorization and lifetime

- The caller is the account that authorized the request, as the server identifies it. It MUST stay the
  same when the access token is refreshed. Several connections, also from different hosts, can belong to
  one caller.
- The server checks the caller's access to the source on `realtime/open`. `realtime/list` leaves out
  sources the caller may not open. Opening one returns the same error as an unknown source.
- Tickets are single-use, expire within 30 seconds, and are bound to the caller, source and
  connection. The host sends the ticket as a WebSocket subprotocol, never in the URL:
  `["mcp.realtime.v1", "ticket.<ticket>"]`. The server selects `mcp.realtime.v1`.
- `authorizedUntil` is enforced on the open connection for both profiles. At the deadline the server
  sends `ended` and closes. The host opens again if it wants to continue. It is never later than the
  expiry of the access token that opened the connection.
- When either side closes the media or socket connection, the server cleans up without waiting for
  `realtime/close`.
- Ticket and connection records sit behind a store interface. The default is in memory. With a shared
  store, a ticket issued by one instance works once on any instance, and `realtime/close` works from
  any instance.
