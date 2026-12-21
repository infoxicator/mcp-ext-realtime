export const documents = {
  "mcp-channels-sep.md": `# MCP Realtime Channels

## Abstract

Realtime Channels let a host subscribe to continuous data such as cursor movements, telemetry, and media while keeping ordinary MCP tool calls stateless.

## Control plane

The host discovers descriptors with channels/list. Each descriptor advertises a direction, media types, and supported transports. The host chooses a transport with channels/open and later releases it with channels/close.

## Transport ownership

For WebSocket channels, the server issues a short-lived, single-use ticket. The host redeems it and owns the resulting connection. A sandboxed app exchanges messages with the host without receiving the ticket or opening a socket.

## Model and app delivery

The host can deliver the same stream to the sandboxed app and the model bridge. For a collaborative editor, that means the user and model can see the same cursors and apply incremental edits to the same document.

## Interoperability

A channel can work without an app. A headless host can use the same discovery, open, transport, and close flow.
`,
  "channel-router.ts": `type Frame = {
  channelId: string;
  sessionId: string;
  sequence: number;
  payload: unknown;
};

type Subscriber = (frame: Frame) => void;

export class ChannelRouter {
  private readonly subscribers = new Map<string, Set<Subscriber>>();
  private readonly lastSequence = new Map<string, number>();

  subscribe(channelId: string, receive: Subscriber): () => void {
    const listeners = this.subscribers.get(channelId) ?? new Set();
    listeners.add(receive);
    this.subscribers.set(channelId, listeners);

    return () => {
      listeners.delete(receive);
      // TODO: Remove the channel when its last listener leaves.
    };
  }

  route(frame: Frame): void {
    // TODO: Is a sequence number global to a channel or local to a session?
    const previous = this.lastSequence.get(frame.channelId) ?? -1;
    if (frame.sequence < previous) return;

    this.lastSequence.set(frame.channelId, frame.sequence);
    for (const receive of this.subscribers.get(frame.channelId) ?? []) {
      receive(frame);
    }
  }
}
`,
};
