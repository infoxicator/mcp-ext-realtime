import WebSocket from "ws";
import { clock } from "./clock.js";

/**
 * A WebSocket that opens a second one when the first goes quiet, instead of waiting for TCP to recover.
 * `onOpen` runs for each, so that the host can resend what was not confirmed.
 */
export class LiveSocket {
  private socket: WebSocket | undefined;
  private lastHeard = -Infinity;
  private readonly timer: NodeJS.Timeout;
  private closed = false;
  replaced = 0;

  constructor(private readonly url: string, private readonly quietMs: number, private readonly onMessage: (data: Buffer, isBinary: boolean) => void,
    private readonly onOpen: () => void = () => {}, quietFrom = 0, quietTo = Infinity) {
    // Outside the media there is nothing to hear.
    this.lastHeard = clock();
    this.dial();
    this.timer = setInterval(() => {
      if (clock() - Math.max(this.lastHeard, quietFrom) < this.quietMs || clock() > quietTo) return;
      this.lastHeard = clock();
      this.dial();
    }, 50);
  }
  private dial(): void {
    const socket = new WebSocket(this.url, { perMessageDeflate: false });
    socket.on("error", () => {});
    socket.on("open", () => {
      if (this.closed) return socket.terminate();
      if (this.socket) { this.replaced += 1; this.socket.terminate(); }
      this.socket = socket;
      this.lastHeard = clock();
      this.onOpen();
    });
    socket.on("message", (data, isBinary) => {
      if (this.closed) return;
      this.lastHeard = clock();
      this.onMessage(data as Buffer, isBinary);
    });
  }
  get ready(): boolean { return this.socket?.readyState === WebSocket.OPEN; }
  send(data: string | Buffer): void { if (this.ready) this.socket!.send(data); }
  close(): void { this.closed = true; clearInterval(this.timer); this.socket?.terminate(); }
}
