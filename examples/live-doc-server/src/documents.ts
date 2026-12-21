export const documents = {
  "mcp-realtime-sep.md": `# MCP Realtime

## Abstract

The realtime extension lets a host follow continuous data such as cursor movements, telemetry, and media while keeping ordinary MCP tool calls stateless.

## Control plane

The host discovers sources with realtime/list. Each source describes its media, its data, and the profiles it supports. The host picks a profile with realtime/open and closes the connection when it is done.

## Transport ownership

For WebSocket sources, the server issues a short-lived, single-use ticket. The host redeems it and owns the resulting connection. A sandboxed app exchanges messages with the host without receiving the ticket or opening a socket.

## Model and app delivery

The host can deliver the same stream to the sandboxed app and the model bridge. For a collaborative editor, that means the user and model can see the same cursors and apply incremental edits to the same document.

## Interoperability

A source can work without an app. A headless host can use the same discovery, open, and close flow.
`,
  "source-router.ts": `type Frame = {
  sourceId: string;
  connectionId: string;
  sequence: number;
  payload: unknown;
};

type Subscriber = (frame: Frame) => void;

export class SourceRouter {
  private readonly subscribers = new Map<string, Set<Subscriber>>();
  private readonly lastSequence = new Map<string, number>();

  subscribe(sourceId: string, receive: Subscriber): () => void {
    const listeners = this.subscribers.get(sourceId) ?? new Set();
    listeners.add(receive);
    this.subscribers.set(sourceId, listeners);

    return () => {
      listeners.delete(receive);
      // TODO: Remove the source when its last listener leaves.
    };
  }

  route(frame: Frame): void {
    // TODO: Is a sequence number global to a source or local to a session?
    const previous = this.lastSequence.get(frame.sourceId) ?? -1;
    if (frame.sequence < previous) return;

    this.lastSequence.set(frame.sourceId, frame.sequence);
    for (const receive of this.subscribers.get(frame.sourceId) ?? []) {
      receive(frame);
    }
  }
}
`,
};
